import { createHash } from "node:crypto";
import { FieldValue, Timestamp, type DocumentData, type Firestore } from "firebase-admin/firestore";
import { INSERTION_METHOD_OPTIONS, INSERTION_STATUS_OPTIONS } from "../external-performances.ts";
import { arrivalWindowLabel, effectivePostalShipping, getInsertionDate, shippingDeadline } from "../insertion-shipping.ts";
import type { ProjectPerson } from "../people.ts";
import type { CastMember, StaffRole } from "../performance.ts";
import { getAttendanceParticipationMode } from "../attendance-participation.ts";
import { normalizeRehearsalParticipationTypes } from "../rehearsal-participation.ts";
import { REHEARSAL_TYPE_OPTIONS } from "../rehearsals.ts";

export const CHANGE_EVENTS = "projectLineChangeEvents";
export const TOKYO_DAY_MS = 86_400_000;
const CUTOFF_UTC_MS = 11 * 3_600_000;
export const EVENT_RETENTION_MS = 30 * TOKYO_DAY_MS;
const HISTORICAL_READ_LIMIT_MS = 55 * 60_000;

export const digestId = (value: string) => createHash("sha256").update(value).digest("hex");
const stringValue = (value: unknown) => typeof value === "string" ? value.trim() : "";
const millis = (value: unknown) => value instanceof Timestamp ? value.toMillis() : null;
export function latestTokyoCutoff(now: number) {
  return Math.floor((now - CUTOFF_UTC_MS) / TOKYO_DAY_MS) * TOKYO_DAY_MS + CUTOFF_UTC_MS;
}

export function projectLineActivation(value: string | undefined) {
  if (!value) return null;
  const time = Date.parse(value);
  if (!Number.isFinite(time) || !/(?:Z|[+-]\d\d:\d\d)$/.test(value)) throw new Error("invalid_project_line_activation");
  return time;
}

export type ChangeKind = "insertion" | "attendance";
export type ChangeValues = Record<string, string>;
export type RehearsalContext = {
  id: string;
  start: number;
  end: number | null;
  categories: { id: string; label: string }[];
};
export type ChangeEvent = {
  eventId: string;
  projectId: string;
  targetId: string;
  kind: ChangeKind;
  action: "create" | "update" | "delete";
  occurredAt: Timestamp;
  before: ChangeValues | null;
  after: ChangeValues | null;
  participantName: string;
  rehearsals: RehearsalContext[];
  contextUnavailable?: true;
};

const protectedValue = (value: unknown) => stringValue(value) ? digestId(stringValue(value)) : "";
export function insertionValues(data?: DocumentData): ChangeValues | null {
  const insertion = data?.insertion;
  if (!insertion) return null;
  const shipping = effectivePostalShipping(insertion);
  const quantity = insertion.quantity;
  return {
    organization: stringValue(data.organizationName),
    title: stringValue(data.performanceName),
    venue: stringValue(data.venue),
    method: INSERTION_METHOD_OPTIONS.find(({ value }) => value === insertion.method)?.label ?? "",
    date: stringValue(insertion.dateTimeText),
    insertionDate: getInsertionDate(insertion),
    workers: insertion.method === "with_work" ? stringValue(insertion.workers) : "",
    quantity: Number.isFinite(quantity) ? `${quantity}部` : "",
    address: protectedValue(insertion.postalAddress),
    recipient: protectedValue(insertion.postalRecipient),
    arrivalText: stringValue(insertion.postalArrivalText),
    arrivalDate: stringValue(shipping?.arrivalDate),
    arrivalWindow: arrivalWindowLabel(shipping),
    transitDays: shipping && Number.isInteger(shipping.transitDays) ? `${shipping.transitDays}日` : "",
    bufferDays: shipping && Number.isInteger(shipping.bufferDays) ? `${shipping.bufferDays}日` : "",
    deadline: shippingDeadline(shipping),
    shippedDate: stringValue(shipping?.shippedDate),
    status: INSERTION_STATUS_OPTIONS.find(({ value }) => value === insertion.status)?.label ?? "",
    note: protectedValue(insertion.note),
  };
}

export function attendanceValues(data?: DocumentData): ChangeValues | null {
  if (!data) return null;
  return {
    status: stringValue(data.status),
    from: data.status === "attending" ? stringValue(data.availableFrom) : "",
    until: data.status === "attending" ? stringValue(data.availableUntil) : "",
  };
}

export function rehearsalCategory(data: DocumentData): { id: string; label: string } {
  const type = stringValue(data.type) || "other";
  const custom = type === "other" && stringValue(data.customType);
  return custom
    ? { id: `custom-${digestId(custom)}`, label: custom }
    : { id: type, label: REHEARSAL_TYPE_OPTIONS.find(({ value }) => value === type)?.label ?? type };
}

export function rehearsalContext(id: string, data: DocumentData, changedAt: number): RehearsalContext | null {
  const start = millis(data.startAt);
  const end = millis(data.endAt);
  if (start === null || (end ?? start) <= changedAt || data.cancelled === true || data.status === "cancelled") return null;
  // Canonical rehearsal documents have a single type. Accept keyed categories
  // when supplied by an extended schedule schema.
  const extra = Array.isArray(data.categoryIds) ? data.categoryIds.filter((item: unknown) =>
    typeof item === "string" && /^[a-z0-9_-]{1,128}$/.test(item)) as string[] : [];
  const categories = extra.length
    ? [...new Set(extra)].map((type) => rehearsalCategory({ type }))
    : [rehearsalCategory(data)];
  return { id, start, end, categories };
}

export function scopeAttendanceRehearsals(
  person: ProjectPerson, context: RehearsalContext[], cast: CastMember[], staff: StaffRole[],
): RehearsalContext[] {
  const mode = getAttendanceParticipationMode(person, cast, staff);
  if (mode === "disabled") return [];
  if (mode === "optional_staff") return context;
  const selected = new Set<string>(person.rehearsalParticipationTypes);
  const builtIn = new Set<string>(REHEARSAL_TYPE_OPTIONS.map(({ value }) => value));
  return context.flatMap((rehearsal) => {
    const matching = rehearsal.categories.filter(({ id }) => selected.has(id));
    // Free-form categories have no match in the existing participant selector.
    // The date-level answer is all we have when every category is unclassified.
    const categories = matching.length ? matching : rehearsal.categories.every(({ id }) => !builtIn.has(id))
      ? rehearsal.categories : [];
    return categories.length ? [{ ...rehearsal, categories }] : [];
  });
}

async function attendanceContext(db: Firestore, projectId: string, data: DocumentData, changedAt: Timestamp) {
  const project = db.collection("projects").doc(projectId);
  const date = stringValue(data.date);
  const start = Date.parse(`${date}T00:00:00+09:00`);
  const personId = stringValue(data.participantId);
  if (!Number.isFinite(start) || !personId || personId.includes("/")) return null;
  // Read source context as at the change, including when trigger delivery is delayed.
  const context = async (tx: FirebaseFirestore.Transaction) => {
    const [projectDoc, personDoc, legacyDoc, rehearsalDocs] = await Promise.all([
      tx.get(project),
      tx.get(project.collection("people").doc(personId)),
      tx.get(project.collection("participants").doc(personId)),
      tx.get(project.collection("rehearsals")
        .where("startAt", ">=", Timestamp.fromMillis(start))
        .where("startAt", "<", Timestamp.fromMillis(start + TOKYO_DAY_MS))),
    ]);
    const person = personDoc.data() ?? legacyDoc.data();
    if (!projectDoc.exists || !person) return null;
    const participantName = stringValue(person.displayName) || "表示名未設定";
    const values = {
      id: personId,
      active: personDoc.exists ? person.active === true : person.active !== false,
      attendanceTarget: !personDoc.exists || person.attendanceTarget === true,
      rehearsalParticipationTypes: normalizeRehearsalParticipationTypes(
        person.rehearsalParticipationTypes, person.specialPractice,
      ),
    } as ProjectPerson;
    const rehearsals = rehearsalDocs.docs.flatMap((doc) => {
      const rehearsal = rehearsalContext(doc.id, doc.data(), changedAt.toMillis());
      return rehearsal ? [rehearsal] : [];
    });
    return {
      participantName,
      rehearsals: scopeAttendanceRehearsals(values, rehearsals, projectDoc.get("cast") ?? [], projectDoc.get("staff") ?? []),
    };
  };
  return db.runTransaction(context, { readOnly: true, readTime: changedAt });
}

export async function recordProjectLineChange(input: {
  db: Firestore; activation: number | null; eventId: string; projectId: string; targetId: string;
  kind: ChangeKind; occurredAt: Timestamp; before?: DocumentData; after?: DocumentData;
}) {
  const time = input.occurredAt.toMillis();
  if (input.activation === null || time < input.activation) return;
  const extract = input.kind === "insertion" ? insertionValues : attendanceValues;
  const before = extract(input.before);
  const after = extract(input.after);
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  const ref = input.db.collection(CHANGE_EVENTS).doc(digestId(`${input.kind}:${input.eventId}`));
  if ((await ref.get()).exists) return;
  const source = input.after ?? input.before;
  // A current rehearsal can have a different category or participant scope.
  // Keep an audit event, but never infer a recipient from that current data.
  const context = input.kind === "attendance" && source && Date.now() - time < HISTORICAL_READ_LIMIT_MS
    ? await attendanceContext(input.db, input.projectId, source, input.occurredAt) : null;
  const event: ChangeEvent = {
    eventId: input.eventId, projectId: input.projectId, targetId: input.targetId, kind: input.kind,
    occurredAt: input.occurredAt, action: before === null ? "create" : after === null ? "delete" : "update",
    before, after, participantName: context?.participantName ?? "", rehearsals: context?.rehearsals ?? [],
    ...(input.kind === "attendance" && !context ? { contextUnavailable: true as const } : {}),
  };
  try {
    await ref.create({ ...event, recordedAt: FieldValue.serverTimestamp() });
  } catch (error) {
    if ((error as { code?: unknown }).code !== 6) throw error;
  }
}
