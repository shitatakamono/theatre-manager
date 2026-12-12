import { randomUUID } from "node:crypto";
import { FieldValue, Timestamp, type DocumentReference, type Firestore } from "firebase-admin/firestore";
import { CHANGE_EVENTS, digestId, EVENT_RETENTION_MS, latestTokyoCutoff, TOKYO_DAY_MS, type ChangeEvent, type ChangeKind } from "./project-line-change-events.ts";
import { buildProjectLineText, summarizeProjectLineChanges, type SummaryRow } from "./project-line-change-summary.ts";
import { readShippingLineRecipient } from "./insertion-shipping-alert.ts";
import { LineMessagingError } from "./line-messaging.ts";
import { readProjectLineAudience, selectedProjectLineUids } from "./project-line-settings.ts";

export const CHANGE_DELIVERIES = "projectLineChangeDeliveries";
export const CHANGE_BATCHES = "projectLineChangeBatches";
const CONTROL = "projectLineChangeControl";
const LEASE_MS = 120_000;
const MAX_ATTEMPTS = 4;
const MAX_AGE_MS = 18 * 3_600_000;
const RETRY_MS = [10, 30, 60].map((minutes) => minutes * 60_000);

type Send = (payload: { lineUserId: string; text: string; retryKey: string }) => Promise<void>;
type Delivery = {
  uid: string; kind: ChangeKind; projectId: string; batchId: string; cutoff: number;
  categories: (string | null)[]; text: string; retryKey: string; attempts: number;
  recipientHash?: string; lease?: string; firstAttemptAt?: number; nextAttemptAt: Timestamp; status: string;
};

async function createOnce(ref: DocumentReference, data: FirebaseFirestore.DocumentData) {
  try {
    await ref.create(data);
  } catch (error) {
    if ((error as { code?: unknown }).code !== 6) throw error;
  }
}

async function prepareBatch(db: Firestore, projectId: string, kind: ChangeKind, cutoff: number, events: ChangeEvent[], appUrl: string) {
  const batchId = digestId(JSON.stringify([cutoff, projectId, kind]));
  const batch = db.collection(CHANGE_BATCHES).doc(batchId);
  if ((await batch.get()).exists) return;
  const rows = summarizeProjectLineChanges(events);
  const audience = rows.length
    ? await db.runTransaction((tx) => readProjectLineAudience(db, projectId, tx), { readOnly: true })
    : null;
  const byUid = new Map<string, SummaryRow[]>();
  if (audience) {
    const byCategory = new Map<string | null, Set<string>>();
    for (const row of rows) {
      let uids = byCategory.get(row.category);
      if (!uids) {
        uids = selectedProjectLineUids(audience.recipients, audience.settings, row.category);
        byCategory.set(row.category, uids);
      }
      for (const uid of uids) {
        if (!byUid.has(uid)) byUid.set(uid, []);
        byUid.get(uid)!.push(row);
      }
    }
    const url = new URL(`/projects/${encodeURIComponent(projectId)}/${kind === "insertion" ? "external-performances" : "rehearsals"}`, appUrl).href;
    const recipients = [...byUid.entries()];
    for (let offset = 0; offset < recipients.length; offset += 20) {
      await Promise.all(recipients.slice(offset, offset + 20).map(async ([uid, changes]) => {
        const delivery: Delivery = {
          uid, kind, projectId, batchId, cutoff, categories: [...new Set(changes.map(({ category }) => category))],
          text: buildProjectLineText(audience.name, kind, changes, url), retryKey: randomUUID(),
          attempts: 0, nextAttemptAt: Timestamp.fromMillis(cutoff), status: "pending",
        };
        await createOnce(db.collection(CHANGE_DELIVERIES).doc(digestId(JSON.stringify([batchId, uid]))), delivery);
      }));
    }
  }
  await createOnce(batch, {
    projectId, kind, cutoff, eventCount: events.length, changeCount: rows.length, recipientCount: byUid.size,
    unresolvedAttendanceEvents: events.filter(({ contextUnavailable }) => contextUnavailable).length,
  });
}

export async function prepareProjectLineChanges(input: {
  db: Firestore; activation: number; scheduledAt: number; appUrl: string; clock?: () => number;
}) {
  const { db, activation, appUrl, clock = Date.now } = input;
  const end = latestTokyoCutoff(input.scheduledAt);
  const cursor = db.collection(CONTROL).doc("daily");
  let start = Math.max((await cursor.get()).get("lastCutoff") ?? activation, activation);
  let batches = 0;
  let preparationErrors = 0;
  let unresolvedAttendanceEvents = 0;
  for (let windows = 0; start < end && windows < 7; windows++) {
    const cutoff = latestTokyoCutoff(start) + TOKYO_DAY_MS;
    // Immutable server timestamps form half-open windows. A trigger recorded
    // after the cutoff naturally enters the next window, including late deletes.
    const docs = await db.collection(CHANGE_EVENTS)
      .where("recordedAt", ">=", Timestamp.fromMillis(start))
      .where("recordedAt", "<", Timestamp.fromMillis(cutoff)).get();
    const groups = new Map<string, ChangeEvent[]>();
    for (const doc of docs.docs) {
      const event = doc.data() as ChangeEvent;
      if (event.occurredAt.toMillis() < activation) continue;
      if (event.contextUnavailable) unresolvedAttendanceEvents++;
      const key = JSON.stringify([event.projectId, event.kind]);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(event);
    }
    for (const events of groups.values()) {
      const { projectId, kind } = events[0];
      try {
        await prepareBatch(db, projectId, kind, cutoff, events, appUrl);
        batches++;
      } catch {
        preparationErrors++;
      }
    }
    // Other projects can still send while this window waits for recovery.
    if (preparationErrors) break;
    // A window is replayable until its cursor is committed. At this point
    // each batch and all pending deliveries are durable, so events can expire.
    const pendingRetention = docs.docs.filter((doc) => !doc.get("expiresAt"));
    const expiresAt = Timestamp.fromMillis(clock() + EVENT_RETENTION_MS);
    for (let offset = 0; offset < pendingRetention.length; offset += 400) {
      const writes = db.batch();
      for (const event of pendingRetention.slice(offset, offset + 400)) writes.update(event.ref, { expiresAt });
      await writes.commit();
    }
    await db.runTransaction(async (tx) => {
      if (((await tx.get(cursor)).get("lastCutoff") ?? 0) < cutoff) tx.set(cursor, { lastCutoff: cutoff });
    });
    start = cutoff;
  }
  return { batches, preparationErrors, unresolvedAttendanceEvents };
}

export function projectLineRetryable(error: unknown) {
  return error instanceof LineMessagingError && !error.monthlyLimit
    && ["line_rate_limited", "line_network_error", "line_server_error"].includes(error.code);
}

async function attemptDelivery(db: Firestore, ref: DocumentReference, now: number, activation: number, send: Send, clock: () => number) {
  const lease = randomUUID();
  const job = await db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data() as Delivery | undefined;
    if (!current?.nextAttemptAt || current.nextAttemptAt.toMillis() > now) return null;
    const expired = current.firstAttemptAt !== undefined && current.firstAttemptAt + MAX_AGE_MS <= now;
    if (current.cutoff <= activation || expired || current.attempts >= MAX_ATTEMPTS) {
      tx.update(ref, {
        status: current.attempts ? "failed_unconfirmed" : "skipped", errorCode: "expired_or_exhausted",
        nextAttemptAt: FieldValue.delete(), text: FieldValue.delete(), lease: FieldValue.delete(),
        expiresAt: Timestamp.fromMillis(now + EVENT_RETENTION_MS),
      });
      return null;
    }
    tx.update(ref, { status: "processing", lease, nextAttemptAt: Timestamp.fromMillis(now + LEASE_MS) });
    return current;
  });
  if (!job) return null;
  const finish = async (status: string, errorCode: string | null, retryAt?: number) => {
    return db.runTransaction(async (tx) => {
      if ((await tx.get(ref)).get("lease") !== lease) return null;
      tx.update(ref, {
        status, errorCode, updatedAt: FieldValue.serverTimestamp(), lease: FieldValue.delete(),
        nextAttemptAt: retryAt === undefined ? FieldValue.delete() : Timestamp.fromMillis(retryAt),
        ...(retryAt === undefined ? {
          text: FieldValue.delete(), expiresAt: Timestamp.fromMillis(clock() + EVENT_RETENTION_MS),
        } : {}),
      });
      return status;
    });
  };
  // Re-read the current project, role mapping, audience and both LINE links on
  // every attempt. Keep the retry payload and LINE destination immutable.
  const authorized = await db.runTransaction(async (tx) => {
    const stored = await tx.get(ref);
    if (stored.get("lease") !== lease || stored.get("nextAttemptAt").toMillis() <= clock() + 10_000) return undefined;
    const audience = await readProjectLineAudience(db, job.projectId, tx, job.uid);
    if (!audience || !job.categories.every((category) =>
      selectedProjectLineUids(audience.recipients, audience.settings, category).has(job.uid))) return null;
    const lineId = await readShippingLineRecipient(db, job.uid, tx);
    if (!lineId || (job.recipientHash && job.recipientHash !== digestId(lineId))) return null;
    if (stored.get("nextAttemptAt").toMillis() <= clock() + 10_000) return undefined;
    tx.update(ref, {
      attempts: job.attempts + 1,
      firstAttemptAt: job.firstAttemptAt ?? clock(),
      recipientHash: digestId(lineId),
    });
    return lineId;
  });
  if (authorized === undefined) return null;
  if (!authorized) return finish(job.attempts ? "skipped_after_attempt" : "skipped", "recipient_no_longer_eligible");
  try {
    await send({ lineUserId: authorized, text: job.text, retryKey: job.retryKey });
  } catch (error) {
    const temporary = projectLineRetryable(error);
    const retry = temporary && job.attempts + 1 < MAX_ATTEMPTS;
    const errorCode = error instanceof LineMessagingError
      ? error.monthlyLimit ? "line_monthly_limit" : error.code
      : "unexpected_send_error";
    const status = retry ? "retry" : temporary || job.attempts > 0 ? "failed_unconfirmed" : "failed";
    return finish(status, errorCode, retry ? clock() + RETRY_MS[job.attempts] : undefined);
  }
  return finish("accepted", null);
}

export async function sendDueProjectLineChanges(input: {
  db: Firestore; activation: number; send: Send; clock?: () => number;
}) {
  const clock = input.clock ?? Date.now;
  const now = clock();
  const jobs = await input.db.collection(CHANGE_DELIVERIES).where("nextAttemptAt", "<=", Timestamp.fromMillis(now))
    .orderBy("nextAttemptAt").limit(250).get();
  const result: Record<string, number> = {};
  for (let offset = 0; offset < jobs.docs.length; offset += 8) {
    const results = await Promise.allSettled(jobs.docs.slice(offset, offset + 8).map((doc) =>
      attemptDelivery(input.db, doc.ref, clock(), input.activation, input.send, clock)));
    for (const item of results) {
      const key = item.status === "rejected" ? "processing_error" : item.value ?? "unchanged";
      result[key] = (result[key] ?? 0) + 1;
    }
  }
  return result;
}
