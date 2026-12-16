import { createHash, randomUUID } from "node:crypto";
import { FieldValue, type Firestore, type Transaction } from "firebase-admin/firestore";
import { isExternalPerformanceEnded, type ExternalPerformanceInsertion } from "../external-performances.ts";
import { getLineUserLinkId } from "../line-account-link.ts";
import { classifyLineReminderFailure, getTokyoDate, getTokyoDateRange, LINE_REHEARSAL_REMINDER_MAX_ATTEMPTS } from "../line-rehearsal-reminder.ts";
import { arrivalWindowLabel, effectivePostalShipping, getInsertionDate, shippingAlertMessage, shippingAlertRank, shippingDeadline, shiftShippingDate, type ShippingAlertCandidate } from "../insertion-shipping.ts";
import { insertionPlan, insertionPlanMessage, insertionReminderKey, type InsertionPlan } from "../insertion-plans.ts";
import { readProjectLineAudience } from "./project-line-settings.ts";
import { LineMessagingError } from "./line-messaging.ts";

const SETTINGS = "insertionShippingAlertSettings";
const TYPE = "insertion_shipping_alert";
const PLAN_TYPE = "insertion_plan";
function plansActive(value: string | undefined, morning: number) {
  return !!value && /(?:Z|[+-]\d\d:\d\d)$/.test(value) && Date.parse(value) <= morning;
}
const DELIVERIES = "lineNotificationDeliveries";
const LEASE_MS = 5 * 60_000;
const SEND_WINDOW_MS = 3_600_000;
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const validId = (value: unknown): value is string =>
  typeof value === "string" && !!value && value.length <= 128 && !/[/\s]/.test(value) && value !== "." && value !== "..";

type Settings = { enabled: boolean; recipientUids: string[]; revision?: string; changedAt?: { toMillis(): number } };
const defaults: Settings = { enabled: false, recipientUids: [] };
export class ShippingSettingsError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function parseShippingSettings(input: unknown): Settings {
  const values = input as Partial<Settings> | null;
  if (typeof values?.enabled !== "boolean" || !Array.isArray(values.recipientUids) || !values.recipientUids.every(validId)) {
    throw new ShippingSettingsError(400, "通知設定を確認してください。");
  }
  return { enabled: values.enabled, recipientUids: [...new Set(values.recipientUids)].sort() };
}

export function shippingNotificationSettingsRef(db: Firestore, projectId: string) {
  return db.collection(SETTINGS).doc(projectId);
}

export function isShippingNotificationMember(memberUids: unknown, uid: string, role: string) {
  return Array.isArray(memberUids) && memberUids.includes(uid) && ["owner", "editor", "viewer"].includes(role);
}

export async function readShippingLineRecipient(db: Firestore, uid: string, tx?: Transaction): Promise<string | null> {
  const integrationRef = db.doc(`userIntegrations/${uid}/providers/line`);
  const integration = (await (tx ? tx.get(integrationRef) : integrationRef.get())).data();
  const lineId: unknown = integration?.lineUserId;
  if (integration?.provider !== "line" || integration.status !== "linked" || typeof lineId !== "string" || !lineId) return null;
  const reverseRef = db.doc(`lineUserLinks/${getLineUserLinkId(lineId)}`);
  const reverse = (await (tx ? tx.get(reverseRef) : reverseRef.get())).data();
  return reverse?.uid === uid && reverse.lineUserId === lineId ? lineId : null;
}

export async function shippingSettings(db: Firestore, projectId: string, uid: string, next?: Settings) {
  const projectRef = db.collection("projects").doc(projectId);
  const settingsRef = shippingNotificationSettingsRef(db, projectId);
  const { settings, members } = await db.runTransaction(async (tx) => {
    const [project, owner] = await Promise.all([tx.get(projectRef), tx.get(projectRef.collection("members").doc(uid))]);
    const memberUids: unknown = project.data()?.memberUids;
    if (!Array.isArray(memberUids) || !memberUids.includes(uid) || owner.data()?.role !== "owner") {
      throw new ShippingSettingsError(403, "公演Ownerのみ設定できます。");
    }
    const [stored, directory] = await Promise.all([tx.get(settingsRef), tx.get(projectRef.collection("members"))]);
    const members = directory.docs.filter((doc) => isShippingNotificationMember(memberUids, doc.id, doc.get("role")))
      .map((doc) => ({ uid: doc.id, name: String(doc.get("displayName") || "表示名未設定") }));
    const current = (stored.data() as Settings | undefined) ?? defaults;
    if (!next) return { settings: current, members };
    if (next.recipientUids.some((id) => !members.some((member) => member.uid === id))) {
      throw new ShippingSettingsError(400, "現在の公演参加者から担当者を選んでください。");
    }
    if (current.enabled !== next.enabled || JSON.stringify(current.recipientUids) !== JSON.stringify(next.recipientUids)) {
      tx.set(settingsRef, { ...next, revision: randomUUID(), changedAt: FieldValue.serverTimestamp() });
    }
    return { settings: next, members };
  });
  const directory = await Promise.all(members.map(async (member) => ({
    ...member,
    lineStatus: await readShippingLineRecipient(db, member.uid).then((id) => id ? "linked" : "not_linked", () => "unknown"),
  })));
  return { enabled: settings.enabled, recipientUids: settings.recipientUids.filter((id) => members.some((member) => member.uid === id)), members: directory };
}

export function shippingAlertCandidate(id: string, data: FirebaseFirestore.DocumentData, today: string, dueAt: number): ShippingAlertCandidate | null {
  const insertion = data.insertion as ExternalPerformanceInsertion | null;
  if (insertion?.method !== "postal" || !insertion.shipping || insertion.shipping.shippedDate
      || insertion.status === "cancelled" || insertion.status === "completed"
      || (data.createdAt?.toMillis?.() ?? 0) > dueAt) return null;
  const shipping = effectivePostalShipping(insertion);
  if (shipping?.arrivalMode === "auto" && (
    insertion.shipping.arrivalMode !== "auto"
    || isExternalPerformanceEnded({ startDate: data.startDate ?? "", endDate: data.endDate ?? "" }, today)
  )) return null;
  const deadline = shippingDeadline(shipping);
  const rank = shippingAlertRank(today, deadline);
  return !shipping || rank < 0 ? null : { id, organization: data.organizationName, performance: data.performanceName,
    quantity: insertion.quantity, arrival: shipping.arrivalDate, deadline, rank,
    insertionDate: insertion.insertionDate ? getInsertionDate(insertion) : undefined, arrivalWindow: arrivalWindowLabel(shipping) };
}

type ShippingRun = {
  db: Firestore;
  now: Date;
  appUrl: string;
  slot?: "plans";
  planningActiveFrom?: string;
  send: (payload: { lineUserId: string; text: string; retryKey: string }) => Promise<void>;
};
type Delivery = {
  status: string;
  leaseUntil: number;
  attemptCount: number;
  retryKey: string;
  acceptanceUnknown?: boolean;
  destinationHash?: string;
  messageHash?: string;
  cases?: Array<{ id: string; scheduleHash: string; reminderKey?: string }>;
};

const pendingStatuses = ["sending", "failed_retryable"];
const possiblyAccepted = (delivery: Delivery | undefined) =>
  delivery?.status === "sent" || delivery?.status === "sending" || delivery?.acceptanceUnknown === true;
const scheduleHash = (row: ShippingAlertCandidate) => digest(JSON.stringify([row.arrival, row.deadline, row.rank]));

function logReason(reasons: Record<string, number>, reason: string) {
  reasons[reason] = (reasons[reason] ?? 0) + 1;
}

function firestoreReason(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 4 || code === "deadline-exceeded") return "firestore_deadline_exceeded";
  if (code === 7 || code === "permission-denied") return "firestore_permission_denied";
  if (code === 10 || code === "aborted") return "firestore_aborted";
  if (code === 14 || code === "unavailable") return "firestore_unavailable";
  return "shipping_processing_error";
}

export async function runInsertionShippingAlerts(input: ShippingRun) {
  const { db, now } = input;
  const today = getTokyoDate(now);
  const morning = getTokyoDateRange(today).startMillis + 9 * 3_600_000;
  const planning = input.slot === "plans";
  const switched = plansActive(input.planningActiveFrom, morning);
  if (planning && !switched) return null;
  const dueAt = morning + (planning ? 11 * 3_600_000 : 0);
  const type = planning ? PLAN_TYPE : TYPE;
  const elapsed = now.getTime() - dueAt;
  if (elapsed < 0 || elapsed >= 2 * SEND_WINDOW_MS) return null;
  const expired = elapsed >= SEND_WINDOW_MS;
  const summary = {
    projectCount: 0, recipientCount: 0, caseCount: 0, acceptedCount: 0, failedCount: 0,
    retryCount: 0, cancelledCount: 0, duplicateSkippedCount: 0, retriesExhaustedCount: 0, processingErrorCount: 0,
    reasons: {} as Record<string, number>,
  };
  function fail(error: unknown) {
    summary.processingErrorCount++;
    logReason(summary.reasons, firestoreReason(error));
  }
  const targets = new Map<string, Set<string>>();
  function add(projectId: string, uid: string) {
    if (!targets.has(projectId)) targets.set(projectId, new Set());
    targets.get(projectId)!.add(uid);
  }
  // Include previously claimed jobs so disabling a project or removing a recipient closes outstanding retries.
  const [enabled, pending] = await Promise.all([
    expired ? null : db.collection(SETTINGS).where("enabled", "==", true).get().catch((error) => { fail(error); return null; }),
    db.collection(DELIVERIES).where("notificationType", "==", type).where("date", "==", today)
      .get().catch((error) => { fail(error); return null; }),
  ]);
  for (const doc of enabled?.docs ?? []) {
    const uids: unknown = doc.get("recipientUids");
    if (!Array.isArray(uids) || !uids.every(validId)) {
      summary.processingErrorCount++;
      logReason(summary.reasons, "invalid_recipient_settings");
      continue;
    }
    for (const uid of uids) add(doc.id, uid);
  }
  for (const doc of pending?.docs ?? []) {
    if (pendingStatuses.includes(doc.get("status")) && validId(doc.get("projectId")) && validId(doc.get("recipientUid"))) {
      add(doc.get("projectId"), doc.get("recipientUid"));
    }
  }
  summary.projectCount = targets.size;
  const cases = new Set<string>();
  for (const [projectId, recipients] of targets) {
    for (const uid of recipients) {
      summary.recipientCount++;
      try {
        const outcome = await claimShippingAlert(input, { projectId, uid, today, dueAt, expired, type, switched });
        if (outcome.kind === "skip") {
          if (outcome.reason === "duplicate_or_in_progress") summary.duplicateSkippedCount++;
          if (outcome.reason) logReason(summary.reasons, outcome.reason);
          continue;
        }
        if (outcome.kind === "cancel") {
          if (outcome.reason === "retry_window_closed" || outcome.reason === "retry_attempt_limit") summary.retriesExhaustedCount++;
          else summary.cancelledCount++;
          logReason(summary.reasons, outcome.reason);
          continue;
        }
        for (const item of outcome.cases) cases.add(JSON.stringify([projectId, item.id]));
        if (outcome.attemptCount > 1) summary.retryCount++;
        let status = "sent";
        let reason = "line_accepted";
        let acceptanceUnknown = false;
        try {
          await input.send(outcome.payload);
          summary.acceptedCount++;
        } catch (error) {
          summary.failedCount++;
          const lineError = error instanceof LineMessagingError ? error : null;
          reason = lineError?.code ?? "shipping_sender_error";
          const rejected = lineError?.code === "line_access_token_missing"
            || (lineError?.lineStatus != null && lineError.lineStatus >= 400 && lineError.lineStatus < 500 && lineError.lineStatus !== 409);
          // A later 429 cannot resolve an earlier timeout for the same key.
          acceptanceUnknown = outcome.acceptanceUnknown || !rejected;
          const failureCode = lineError?.code ?? "line_network_error";
          status = classifyLineReminderFailure(failureCode, outcome.attemptCount);
          logReason(summary.reasons, reason);
          if (status === "failed_permanent" && classifyLineReminderFailure(failureCode, 1) === "failed_retryable") {
            summary.retriesExhaustedCount++;
            logReason(summary.reasons, "retry_attempt_limit");
          }
        }
        const saved = await input.db.runTransaction(async (tx) => {
          const latest = await tx.get(outcome.delivery);
          if (latest.get("lease") !== outcome.lease) return false;
          tx.update(outcome.delivery, { status, reason, acceptanceUnknown, leaseUntil: 0, updatedAt: FieldValue.serverTimestamp() });
          return true;
        });
        if (!saved) logReason(summary.reasons, "delivery_lease_replaced");
      } catch (error) {
        fail(error);
      }
    }
  }
  summary.caseCount = cases.size;
  return summary;
}

async function claimShippingAlert(
  { db, now, appUrl }: ShippingRun,
  { projectId, uid, today, dueAt, expired, type, switched }: {
    projectId: string; uid: string; today: string; dueAt: number; expired: boolean; type: string; switched: boolean;
  },
) {
  const project = db.collection("projects").doc(projectId);
  const deliveries = db.collection(DELIVERIES);
  const delivery = deliveries.doc(digest(JSON.stringify([type, projectId, uid, today])));
  const planning = type === PLAN_TYPE;
  const lease = randomUUID();
  return db.runTransaction(async (tx) => {
    const previous = (await tx.get(delivery)).data() as Delivery | undefined;
    function skip(reason?: string) { return { kind: "skip", reason } as const; }
    function stop(reason: string, status = "cancelled") {
      if (!previous) return skip(reason);
      tx.update(delivery, { status, reason, lease: null, leaseUntil: 0, updatedAt: FieldValue.serverTimestamp() });
      return { kind: "cancel", reason } as const;
    }
    if (previous?.status === "sent" || (previous?.status === "sending" && previous.leaseUntil > now.getTime())) {
      return skip("duplicate_or_in_progress");
    }
    if (previous && !pendingStatuses.includes(previous.status)) return skip();
    if (expired) return stop("retry_window_closed", "failed_permanent");
    if ((previous?.attemptCount ?? 0) >= LINE_REHEARSAL_REMINDER_MAX_ATTEMPTS) return stop("retry_attempt_limit", "failed_permanent");
    const [settingsSnapshot, projectSnapshot, member] = await Promise.all([
      tx.get(shippingNotificationSettingsRef(db, projectId)), tx.get(project), tx.get(project.collection("members").doc(uid)),
    ]);
    const settings = settingsSnapshot.data() as Settings | undefined;
    const projectData = projectSnapshot.data();
    if (!settings?.enabled) return stop("notifications_disabled");
    if (!settings.recipientUids.includes(uid)) return stop("recipient_removed");
    if ((settings.changedAt?.toMillis() ?? Infinity) > dueAt) return stop("settings_changed_after_cutoff");
    if (!projectData || !isShippingNotificationMember(projectData.memberUids, uid, member.get("role"))) return stop("project_membership_removed");
    if (planning) {
      const audience = await readProjectLineAudience(db, projectId, tx, uid);
      const producer = audience?.recipients.find(({ id }) => id === "production");
      if (!producer?.people.some((person) => person.uid === uid)) return stop("production_role_required");
    }
    const lineUserId = await readShippingLineRecipient(db, uid, tx);
    if (!lineUserId) return stop("line_unlinked");
    const destinationHash = digest(lineUserId);
    if (previous && (!previous.cases || !previous.messageHash || !previous.destinationHash)) return stop("retry_snapshot_missing");
    if (previous && previous.destinationHash !== destinationHash) return stop("line_destination_changed");
    const candidateDocs = previous?.cases
      ? await tx.getAll(...previous.cases.map(({ id }) => project.collection("externalPerformances").doc(id)))
      : (await tx.get(planning
        ? project.collection("externalPerformances").where("insertion.method", "in", ["postal", "with_work", "without_work"])
        : project.collection("externalPerformances").where("insertion.method", "==", "postal"))).docs;
    const schedules = previous?.cases && new Map(previous.cases.map(({ id, scheduleHash }) => [id, scheduleHash]));
    const prior = planning ? (await tx.get(deliveries.doc(digest(JSON.stringify([
      type, projectId, uid, shiftShippingDate(today, -1),
    ]))))).data() as Delivery | undefined : undefined;
    const priorKeys = new Set(possiblyAccepted(prior) ? (prior?.cases ?? []).flatMap(({ reminderKey }) => reminderKey ? [reminderKey] : []) : []);
    const morning = planning ? (await tx.get(deliveries.doc(digest(JSON.stringify([
      TYPE, projectId, uid, today,
    ]))))).data() as Delivery | undefined : undefined;
    if (possiblyAccepted(morning)) for (const { reminderKey } of morning?.cases ?? []) {
      if (reminderKey) priorKeys.add(reminderKey);
    }
    const rows = candidateDocs.sort((first, second) => first.id.localeCompare(second.id, "en")).flatMap<{ plan: InsertionPlan | null; legacy: ShippingAlertCandidate | null; receipt: NonNullable<Delivery["cases"]>[number] }>((doc) => {
      const data = doc.data();
      if (!data || (data.createdAt?.toMillis?.() ?? 0) > dueAt) return [];
      if (planning) {
        const plan = insertionPlan(doc.id, data as Parameters<typeof insertionPlan>[1], today, priorKeys);
        if (!plan) return [];
        const hash = digest(JSON.stringify([plan.method, plan.deadline, plan.rank, plan.weekly, plan.reminder]));
        return schedules && schedules.get(doc.id) !== hash ? [] : [{
          plan, legacy: null, receipt: { id: doc.id, scheduleHash: hash,
            ...(plan.reminder ? { reminderKey: insertionReminderKey(plan) } : {}) },
        }];
      }
      const legacy = shippingAlertCandidate(doc.id, data, today, dueAt);
      if (!legacy || (switched && legacy.rank >= 2)) return [];
      const hash = scheduleHash(legacy);
      return schedules && schedules.get(doc.id) !== hash ? [] : [{
        plan: null, legacy, receipt: { id: doc.id, scheduleHash: hash,
          ...(switched && legacy.deadline === today ? { reminderKey: insertionReminderKey({
            id: doc.id, method: "postal", deadline: legacy.deadline,
          }) } : {}),
        },
      }];
    });
    if (!rows.length) return stop("no_eligible_cases");
    const link = `${appUrl.replace(/\/$/, "")}/projects/${encodeURIComponent(projectId)}/external-performances`;
    const projectName = projectData.performanceInfo?.title || projectData.performanceInfo?.performanceName || projectData.name || projectData.title || "公演";
    const text = planning
      ? insertionPlanMessage(projectName, link, today, rows.flatMap(({ plan }) => plan ? [plan] : []))
      : shippingAlertMessage(projectName, link, rows.flatMap(({ legacy }) => legacy ? [legacy] : []));
    const messageHash = digest(text);
    const cases = rows.map(({ receipt }) => receipt);
    const unchanged = previous?.messageHash === messageHash && previous?.cases?.length === cases.length;
    // Only a recorded, explicit non-acceptance permits changing the request and issuing a new retry key.
    const acceptanceUnknown = Boolean(previous && (previous.status === "sending" || previous.acceptanceUnknown !== false));
    if (previous && !unchanged && acceptanceUnknown) return stop("changed_content_acceptance_unknown");
    const retryKey = unchanged && previous ? previous.retryKey : randomUUID();
    const attemptCount = (previous?.attemptCount ?? 0) + 1;
    tx.set(delivery, { notificationType: type, projectId, recipientUid: uid, date: today, cases, destinationHash, messageHash,
      retryKey, attemptCount, acceptanceUnknown, lease, status: "sending", leaseUntil: now.getTime() + LEASE_MS, updatedAt: FieldValue.serverTimestamp() });
    return { kind: "send", delivery, lease, payload: { lineUserId, text, retryKey }, cases, attemptCount, acceptanceUnknown } as const;
  });
}
