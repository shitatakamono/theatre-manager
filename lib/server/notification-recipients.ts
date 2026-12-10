import type { Firestore } from "firebase-admin/firestore";
import type { NotificationMatrix, RecipientCell, RecipientGroup } from "../notification-recipients.ts";
import { getPersonAssociations, sortManagedPeople } from "../people-management.ts";
import type { CastMember, StaffRole } from "../performance.ts";
import { requireFirebaseUid } from "../line-account-link.ts";
import { adminDb } from "./firebase-admin.ts";
import {
  isShippingNotificationMember, parseShippingSettings, readShippingLineRecipient, shippingNotificationSettingsRef,
} from "./insertion-shipping-alert.ts";
import { LineProjectLinkError, readOwnerLineLinkRecipient, readPersonLineStatus, requireOwner } from "./line-link-events.ts";
import { lineReminderCandidates, loadLineReminderPeople, readRehearsalLineRecipient } from "./line-rehearsal-reminder.ts";

async function cell(target: boolean | null, read: () => Promise<string | null>, enabled: boolean | null = true): Promise<RecipientCell> {
  if (target === false) return { target, status: "excluded" };
  if (target === null || enabled === null) return { target, status: "unknown" };
  if (!enabled) return { target, status: "paused" };
  try {
    return { target, status: await read() !== null ? "ready" : "blocked" };
  } catch {
    return { target, status: "unknown" };
  }
}

export async function listNotificationRecipients(input: { uid: string; projectId: string; db?: Firestore }): Promise<NotificationMatrix> {
  const db = input.db ?? adminDb;
  const uid = requireFirebaseUid(input.uid);
  await requireOwner(db, input.projectId, uid);
  const projectRef = db.collection("projects").doc(input.projectId);
  const project = await projectRef.get();
  const memberUids: unknown = project.get("memberUids");
  if (!project.exists || !Array.isArray(memberUids) || !memberUids.includes(uid)) throw new LineProjectLinkError("forbidden", 403);

  const [people, members, shipping] = await Promise.all([
    loadLineReminderPeople(db, input.projectId),
    projectRef.collection("members").select("role", "displayName").get(),
    (async () => {
      const stored = await shippingNotificationSettingsRef(db, input.projectId).get();
      const settings = stored.exists ? parseShippingSettings(stored.data()) : { enabled: false, recipientUids: [] };
      return { ...settings, hasCutoff: typeof stored.get("changedAt")?.toMillis === "function" };
    })().catch(() => null),
  ]);
  const rehearsalPeople = lineReminderCandidates(people);
  const cast: unknown = project.get("cast");
  const staff: unknown = project.get("staff");
  const castMembers = Array.isArray(cast) ? cast as CastMember[] : [];
  const staffRoles = Array.isArray(staff) ? staff as StaffRole[] : [];
  const peopleOrder = new Map(sortManagedPeople(people, castMembers, staffRoles, "cast_first").map((person, index) => [person.id, index]));
  const directory = new Map(members.docs.map((doc) => [doc.id, doc.data()]));
  const shippingUids = new Set(shipping?.recipientUids);
  const rows: Array<{ name: string; uid: string | null; personId: string | null }> = people.filter((person) =>
    !person.linkedUserUid || rehearsalPeople.get(person.linkedUserUid)?.id === person.id
  ).map((person) => ({
    name: person.displayName.trim() || "表示名未設定",
    uid: person.linkedUserUid,
    personId: person.id,
  }));
  for (const [memberUid, member] of directory) {
    if (rehearsalPeople.has(memberUid) || (member.role !== "owner"
      && !(isShippingNotificationMember(memberUids, memberUid, member.role) && (!shipping || shippingUids.has(memberUid))))) continue;
    rows.push({ name: String(member.displayName || "表示名未設定"), uid: memberUid, personId: null });
  }

  async function readRow({ uid: user, personId, name }: typeof rows[number]): Promise<NotificationMatrix["rows"][number]> {
    const association = personId === null ? null : getPersonAssociations(personId, name, castMembers, staffRoles);
    const group: RecipientGroup = !association ? "account" : association.cast ? "cast" : association.staff ? "staff" : "other";
    const member = user ? directory.get(user) : undefined;
    const shippingTarget = user && isShippingNotificationMember(memberUids, user, member?.role)
      ? shipping ? shippingUids.has(user) : null
      : false;
    const [line, rehearsal, shippingCell, lineLink] = await Promise.all([
      user ? readPersonLineStatus(async () => {
        const ref = db.collection("userIntegrations").doc(requireFirebaseUid(user)).collection("providers").doc("line");
        const [document] = await db.getAll(ref, { fieldMask: ["provider", "status"] });
        return document.data();
      }) : "not_linked" as const,
      cell(personId !== null, () => user && personId ? readRehearsalLineRecipient(db, input.projectId, user, personId) : Promise.resolve(null)),
      cell(shippingTarget, () => user && shipping?.hasCutoff ? readShippingLineRecipient(db, user) : Promise.resolve(null), shipping?.enabled ?? null),
      cell(member?.role === "owner", () => user ? readOwnerLineLinkRecipient(db, user) : Promise.resolve(null)),
    ]);
    return {
      name, line, group, peopleOrder: personId === null ? null : peopleOrder.get(personId) ?? null,
      notifications: { rehearsalReminder: rehearsal, rehearsalChange: rehearsal, shipping: shippingCell, lineLink },
    };
  }
  const result: NotificationMatrix["rows"] = [];
  for (let offset = 0; offset < rows.length; offset += 20) {
    result.push(...await Promise.all(rows.slice(offset, offset + 20).map(readRow)));
  }
  return { shippingEnabled: shipping?.enabled ?? null, rows: result.sort((a, b) => a.name.localeCompare(b.name, "ja")) };
}
