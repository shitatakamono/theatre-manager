import { FieldValue, type DocumentData, type Firestore, type Transaction } from "firebase-admin/firestore";
import {
  defaultProjectLineSettings, lineRecipientSelections, type ProjectLineSettings, type ProjectLineSettingsView,
} from "../project-line-settings.ts";
import type { StaffRole } from "../performance.ts";
import { REHEARSAL_TYPE_OPTIONS } from "../rehearsals.ts";
import { rehearsalCategory } from "./project-line-change-events.ts";
import { isShippingNotificationMember, readShippingLineRecipient } from "./insertion-shipping-alert.ts";

export const PROJECT_LINE_SETTINGS = "projectLineChangeSettings";
const DEFAULT_ROLES = [
  { id: "owner", label: "オーナー" },
  { id: "production", label: "制作（役職名で自動選択）" },
  { id: "direction", label: "演出（役職名で自動選択）" },
];
type Recipient = { id: string; label: string; people: { name: string; uid: string | null }[] };

export class ProjectLineSettingsError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

export function validProjectLineId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 1500
    && !value.includes("/") && value !== "." && value !== "..";
}

export function parseProjectLineSettings(body: unknown): ProjectLineSettings {
  const invalid = () => new ProjectLineSettingsError(400, "LINE通知設定を確認してください。");
  const read = (value: unknown) => {
    if (!Array.isArray(value) || value.length > 250 || !value.every(validProjectLineId)) throw invalid();
    return [...new Set(value)].sort();
  };
  if (!body || typeof body !== "object") throw invalid();
  const { insertion, attendance } = body as Partial<ProjectLineSettings>;
  if (!attendance || typeof attendance !== "object" || Array.isArray(attendance)) throw invalid();
  const entries = Object.entries(attendance);
  if (entries.length > 500 || entries.some(([key]) => !/^[a-z0-9_-]{1,128}$/.test(key))) throw invalid();
  return {
    insertion: insertion === null ? null : read(insertion),
    attendance: Object.fromEntries(entries.map(([key, value]) => [key, read(value)])),
  };
}

export function resolveProjectLineRecipients(
  project: DocumentData, members: Map<string, DocumentData>, people: Map<string, DocumentData>,
): Recipient[] {
  const isMember = (uid: string) => isShippingNotificationMember(project.memberUids, uid, members.get(uid)?.role);
  const owners: Recipient["people"] = [...members].flatMap(([uid, member]) =>
    member.role === "owner" && isMember(uid) ? [{ uid, name: member.displayName || "表示名未設定" }] : []);
  const roles = (Array.isArray(project.staff) ? project.staff as StaffRole[] : [])
    .filter((role) => validProjectLineId(role.id) && role.role?.trim() && Array.isArray(role.members));
  const staff = roles.map((role) => ({
    id: `staff:${role.id}`, label: role.role.trim(),
    people: role.members.flatMap((member) => {
      // Legacy credits without a person ID can be displayed, but linking by
      // name could send project information to the wrong person.
      const person = member.personId ? people.get(member.personId) : null;
      if (member.personId && !person?.active) return [];
      const uid = person?.linkedUserUid;
      return [{
        uid: validProjectLineId(uid) && isMember(uid) ? uid : null,
        name: person?.displayName || member.name || "表示名未設定",
      }];
    }),
  }));
  const byRole = (label: RegExp) => staff.filter((role) => label.test(role.label.normalize("NFKC"))).flatMap(({ people }) => people);
  return [
    { ...DEFAULT_ROLES[0], people: owners },
    { ...DEFAULT_ROLES[1], people: byRole(/^(?:制作|製作|制作担当|制作担当者)$/) },
    { ...DEFAULT_ROLES[2], people: byRole(/^(?:演出|脚本[・/／]演出|作[・/／]演出|脚本[・/／]監督|演出担当|演出担当者)$/) },
    ...staff,
  ];
}

export function selectedProjectLineUids(recipients: Recipient[], settings: ProjectLineSettings, category: string | null) {
  const selected = new Set(lineRecipientSelections(settings, category));
  return new Set(recipients.filter(({ id }) => selected.has(id)).flatMap(({ people }) =>
    people.flatMap(({ uid }) => uid ? [uid] : [])));
}

export async function readProjectLineAudience(db: Firestore, projectId: string, tx: Transaction, uid?: string) {
  const project = db.collection("projects").doc(projectId);
  const settingsRef = db.collection(PROJECT_LINE_SETTINGS).doc(projectId);
  const [projectDoc, settingsDoc, memberDocs] = await Promise.all([
    tx.get(project),
    tx.get(settingsRef),
    uid ? tx.get(project.collection("members").doc(uid)).then((doc) => [doc])
      : tx.get(project.collection("members").select("displayName", "role")).then(({ docs }) => docs),
  ]);
  const data = projectDoc.data();
  if (!data) return null;
  const members = new Map(memberDocs.flatMap((doc) => doc.exists ? [[doc.id, doc.data()!]] : []));
  if (uid && !isShippingNotificationMember(data.memberUids, uid, members.get(uid)?.role)) return null;
  const personIds = [...new Set((Array.isArray(data.staff) ? data.staff as StaffRole[] : [])
    .flatMap((role) => Array.isArray(role.members) ? role.members.map(({ personId }) => personId).filter(validProjectLineId) : []))];
  const people = new Map<string, DocumentData>();
  if (personIds.length && uid) {
    const ids = new Set(personIds);
    const [modern, legacy] = await Promise.all(["people", "participants"].map((collection) =>
      tx.get(project.collection(collection).where("linkedUserUid", "==", uid).select("active", "linkedUserUid", "displayName"))));
    for (const doc of modern.docs) if (ids.has(doc.id)) people.set(doc.id, doc.data());
    const fallback = legacy.docs.filter((doc) => ids.has(doc.id) && !people.has(doc.id));
    if (fallback.length) {
      const overrides = await tx.getAll(...fallback.map((doc) => project.collection("people").doc(doc.id)), { fieldMask: ["active"] });
      for (const [index, doc] of fallback.entries()) {
        if (!overrides[index].exists) people.set(doc.id, { ...doc.data(), active: doc.get("active") !== false });
      }
    }
  } else if (personIds.length) {
    const found = await tx.getAll(...personIds.map((id) => project.collection("people").doc(id)),
      { fieldMask: ["active", "linkedUserUid", "displayName"] });
    for (const doc of found) if (doc.exists) people.set(doc.id, doc.data()!);
    const legacy = personIds.filter((id) => !people.has(id));
    if (legacy.length) {
      const old = await tx.getAll(...legacy.map((id) => project.collection("participants").doc(id)),
        { fieldMask: ["active", "linkedUserUid", "displayName"] });
      for (const doc of old) if (doc.exists) people.set(doc.id, { ...doc.data(), active: doc.get("active") !== false });
    }
  }
  return {
    name: data.performanceInfo?.title || data.performanceInfo?.performanceName || data.title || "公演名未設定",
    settingsRef,
    settings: settingsDoc.exists ? parseProjectLineSettings(settingsDoc.data()) : defaultProjectLineSettings(),
    recipients: resolveProjectLineRecipients(data, members, people),
  };
}

export async function projectLineSettings(
  db: Firestore, projectId: string, uid: string, next?: ProjectLineSettings,
): Promise<ProjectLineSettingsView> {
  const { settings, categories, recipients } = await db.runTransaction(async (tx) => {
    const project = db.collection("projects").doc(projectId);
    const [projectDoc, member] = await Promise.all([tx.get(project), tx.get(project.collection("members").doc(uid))]);
    if (member.get("role") !== "owner" || !isShippingNotificationMember(projectDoc.get("memberUids"), uid, "owner")) {
      throw new ProjectLineSettingsError(403, "公演のオーナーのみLINE通知設定を変更できます。");
    }
    const audience = await readProjectLineAudience(db, projectId, tx);
    if (!audience) throw new ProjectLineSettingsError(404, "公演が見つかりません。");
    const rehearsals = await tx.get(project.collection("rehearsals").select("type", "customType", "categoryIds"));
    const categories = new Map<string, string>(REHEARSAL_TYPE_OPTIONS.map(({ value, label }) => [value, label]));
    for (const doc of rehearsals.docs) {
      const { id, label } = rehearsalCategory(doc.data());
      categories.set(id, label);
      const extra: unknown = doc.get("categoryIds");
      if (Array.isArray(extra)) {
        for (const type of extra) if (typeof type === "string" && /^[a-z0-9_-]{1,128}$/.test(type)) {
          const category = rehearsalCategory({ type });
          categories.set(category.id, category.label);
        }
      }
    }
    const selected = next ?? audience.settings;
    const ids = new Set(audience.recipients.map(({ id }) => id));
    const settings = {
      insertion: selected.insertion?.filter((id) => ids.has(id)) ?? null,
      attendance: Object.fromEntries(Object.entries(selected.attendance).filter(([id]) => categories.has(id))
        .map(([id, values]) => [id, values.filter((role) => ids.has(role))])),
    };
    if (next) {
      if (JSON.stringify(settings) !== JSON.stringify(next)) {
        throw new ProjectLineSettingsError(409, "公演の担当・稽古区分が変更されました。画面を再読み込みしてください。");
      }
      tx.set(audience.settingsRef, { ...settings, updatedAt: FieldValue.serverTimestamp() });
    }
    return { settings, categories: [...categories].map(([id, label]) => ({ id, label })), recipients: audience.recipients };
  });
  const uids = [...new Set(recipients.flatMap(({ people }) => people.flatMap(({ uid }) => uid ? [uid] : [])))];
  const statuses = new Map<string, "linked" | "not_linked" | "unknown">();
  for (let offset = 0; offset < uids.length; offset += 20) {
    await Promise.all(uids.slice(offset, offset + 20).map(async (uid) => {
      statuses.set(uid, await readShippingLineRecipient(db, uid).then((id) => id ? "linked" : "not_linked", () => "unknown"));
    }));
  }
  return {
    settings, categories,
    recipients: recipients.map(({ id, label, people }) => ({
      id, label, people: people.map(({ uid, name }) => ({ name, lineStatus: uid ? statuses.get(uid) ?? "unknown" : "not_linked" })),
    })),
  };
}
