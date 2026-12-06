import { createHash, randomUUID } from "node:crypto";
import { FieldValue, type Firestore, type Transaction } from "firebase-admin/firestore";
import type { ExternalPerformanceInsertion } from "../external-performances.ts";
import { getLineUserLinkId } from "../line-account-link.ts";
import { classifyLineReminderFailure, getTokyoDate, getTokyoDateRange } from "../line-rehearsal-reminder.ts";
import { shippingAlertMessage, shippingAlertRank, shippingDeadline, type ShippingAlertCandidate } from "../insertion-shipping.ts";
import { LineMessagingError } from "./line-messaging.ts";

const SETTINGS = "insertionShippingAlertSettings";
const TYPE = "insertion_shipping_alert";
const LEASE_MS = 5 * 60_000;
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

async function lineRecipient(db: Firestore, uid: string, tx?: Transaction): Promise<string | null> {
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
  const settingsRef = db.collection(SETTINGS).doc(projectId);
  const { settings, members } = await db.runTransaction(async (tx) => {
    const [project, owner] = await Promise.all([tx.get(projectRef), tx.get(projectRef.collection("members").doc(uid))]);
    const memberUids: unknown = project.data()?.memberUids;
    if (!Array.isArray(memberUids) || !memberUids.includes(uid) || owner.data()?.role !== "owner") {
      throw new ShippingSettingsError(403, "公演Ownerのみ設定できます。");
    }
    const [stored, directory] = await Promise.all([tx.get(settingsRef), tx.get(projectRef.collection("members"))]);
    const members = directory.docs.filter((doc) => memberUids.includes(doc.id) && ["owner", "editor", "viewer"].includes(doc.get("role")))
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
    lineStatus: await lineRecipient(db, member.uid).then((id) => id ? "linked" : "not_linked", () => "unknown"),
  })));
  return { enabled: settings.enabled, recipientUids: settings.recipientUids.filter((id) => members.some((member) => member.uid === id)), members: directory };
}

export function shippingAlertCandidate(id: string, data: FirebaseFirestore.DocumentData, today: string, dueAt: number): ShippingAlertCandidate | null {
  const insertion = data.insertion as ExternalPerformanceInsertion | null;
  if (insertion?.method !== "postal" || !insertion.shipping || insertion.shipping.shippedDate
      || insertion.status === "cancelled" || insertion.status === "completed"
      || (data.updatedAt?.toMillis?.() ?? data.createdAt?.toMillis?.() ?? 0) > dueAt) return null;
  const deadline = shippingDeadline(insertion.shipping);
  const rank = shippingAlertRank(today, deadline);
  return rank < 0 ? null : { id, organization: data.organizationName, performance: data.performanceName,
    quantity: insertion.quantity, arrival: insertion.shipping.arrivalDate, deadline, rank };
}

export async function runInsertionShippingAlerts(input: {
  db: Firestore;
  now: Date;
  appUrl: string;
  send: (payload: { lineUserId: string; text: string; retryKey: string }) => Promise<void>;
}) {
  const { db, now } = input;
  const today = getTokyoDate(now);
  const dueAt = getTokyoDateRange(today).startMillis + 9 * 3_600_000;
  if (now.getTime() < dueAt || now.getTime() >= dueAt + 3_600_000) return;
  const enabled = await db.collection(SETTINGS).where("enabled", "==", true).get();
  for (const projectSettings of enabled.docs) {
    const projectId = projectSettings.id;
    const settings = projectSettings.data() as Settings;
    for (const uid of settings.recipientUids) {
      await deliverShippingAlert(input, { projectId, uid, today, dueAt });
    }
  }
}

async function deliverShippingAlert(
  { db, now, appUrl, send }: Parameters<typeof runInsertionShippingAlerts>[0],
  { projectId, uid, today, dueAt }: { projectId: string; uid: string; today: string; dueAt: number },
) {
  const project = db.collection("projects").doc(projectId);
  const delivery = db.collection("lineNotificationDeliveries").doc(digest(JSON.stringify([TYPE, projectId, uid, today])));
  const lease = randomUUID();
  const claim = await db.runTransaction(async (tx) => {
    const previous = (await tx.get(delivery)).data();
    if (["sent", "failed_permanent", "cancelled"].includes(previous?.status)
        || (previous?.status === "sending" && previous.leaseUntil > now.getTime())) return null;
    const [settingsSnapshot, projectSnapshot, member] = await Promise.all([
      tx.get(db.collection(SETTINGS).doc(projectId)), tx.get(project), tx.get(project.collection("members").doc(uid)),
    ]);
    const settings = settingsSnapshot.data() as Settings | undefined;
    const projectData = projectSnapshot.data();
    const eligible = settings?.enabled && (settings.changedAt?.toMillis() ?? Infinity) <= dueAt
      && settings.recipientUids.includes(uid) && Array.isArray(projectData?.memberUids) && projectData.memberUids.includes(uid)
      && ["owner", "editor", "viewer"].includes(member.get("role"));
    const lineUserId = eligible ? await lineRecipient(db, uid, tx) : null;
    const rows = lineUserId ? (await tx.get(project.collection("externalPerformances").where("insertion.method", "==", "postal")))
      .docs.flatMap((doc) => shippingAlertCandidate(doc.id, doc.data(), today, dueAt) ?? []) : [];
    const link = `${appUrl.replace(/\/$/, "")}/projects/${encodeURIComponent(projectId)}/external-performances`;
    const contents = rows.length ? shippingAlertMessage(projectData?.name || projectData?.title || "公演", link, rows) : "";
    const fingerprint = digest(JSON.stringify([settings?.revision, lineUserId, contents, rows]));
    if (!lineUserId || !contents || (previous && previous.fingerprint !== fingerprint)) {
      if (previous) tx.update(delivery, { status: "cancelled", updatedAt: FieldValue.serverTimestamp() });
      return null;
    }
    const retryKey = (previous?.retryKey as string | undefined) ?? randomUUID();
    const attemptCount = (previous?.attemptCount ?? 0) + 1;
    tx.set(delivery, { notificationType: TYPE, projectId, recipientUid: uid, date: today, fingerprint,
      retryKey, attemptCount, lease, status: "sending", leaseUntil: now.getTime() + LEASE_MS, updatedAt: FieldValue.serverTimestamp() });
    return { lineUserId, text: contents, retryKey, attemptCount };
  });
  if (!claim) return;
  let status: string;
  try {
    await send({ lineUserId: claim.lineUserId, text: claim.text, retryKey: claim.retryKey });
    status = "sent";
  } catch (error) {
    status = classifyLineReminderFailure(error instanceof LineMessagingError ? error.code : "line_network_error", claim.attemptCount);
  }
  await db.runTransaction(async (tx) => {
    const latest = await tx.get(delivery);
    if (latest.get("lease") === lease) tx.update(delivery, { status, leaseUntil: 0, updatedAt: FieldValue.serverTimestamp() });
  });
}
