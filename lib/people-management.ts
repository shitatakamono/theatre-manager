import {
  collection,
  doc,
  runTransaction,
  serverTimestamp,
  type Firestore,
} from "firebase/firestore";
import { getActivityActorName, type ActivityActor } from "./activity.ts";
import { sortStaffMembers, sortStaffRoles, type CastMember, type StaffRole } from "./performance.ts";
import {
  buildProjectPersonValues,
  type ProjectPerson,
  type ProjectPersonInput,
  type ProjectPersonValues,
} from "./people.ts";
import {
  buildParticipantValues,
  synchronizeParticipantLinkedUser,
} from "./participants.ts";

export type ManagedPersonInput = Omit<ProjectPersonInput, "active" | "rehearsalParticipationTypes"> & {
  rehearsalParticipationTypes: ProjectPersonValues["rehearsalParticipationTypes"];
};

export const EMPTY_MANAGED_PERSON_INPUT: ManagedPersonInput = {
  displayName: "",
  attendanceTarget: false,
  specialPractice: "none",
  rehearsalParticipationTypes: [],
  linkedUserUid: null,
  publicNote: "",
};

export type PersonAssociations = {
  cast: boolean;
  staff: boolean;
  castLabels: string[];
  staffRoles: string[];
};

export type ManagedPeopleSort =
  | "cast_order"
  | "staff_order"
  | "cast_first"
  | "staff_first"
  | "name";

export type PeopleManagementListSort = Extract<
  ManagedPeopleSort,
  "cast_first" | "staff_first"
>;

export const PEOPLE_MANAGEMENT_SORT_OPTIONS: readonly {
  value: PeopleManagementListSort;
  label: string;
}[] = [
  { value: "cast_first", label: "キャスト優先" },
  { value: "staff_first", label: "スタッフ優先" },
];

export function normalizePeopleManagementListSort(value: string): PeopleManagementListSort {
  return value === "staff_first" ? "staff_first" : "cast_first";
}

const japaneseNameCollator = new Intl.Collator("ja");

async function resolveFirestore(firestore?: Firestore): Promise<Firestore> {
  if (firestore) return firestore;
  return (await import("./firebase.ts")).db;
}

function participantValues(values: ProjectPersonValues) {
  return buildParticipantValues({
    displayName: values.displayName,
    specialPractice: values.specialPractice,
    rehearsalParticipationTypes: values.rehearsalParticipationTypes,
    linkedUserUid: values.linkedUserUid,
    publicNote: values.publicNote,
    active: values.active && values.attendanceTarget,
  });
}

function sameFields(
  current: Record<string, unknown>,
  next: Record<string, unknown>,
  fields: readonly string[]
): boolean {
  return fields.every((field) => {
    const currentValue = current[field];
    const nextValue = next[field];
    if (Array.isArray(currentValue) && Array.isArray(nextValue)) {
      return currentValue.length === nextValue.length
        && currentValue.every((value, index) => value === nextValue[index]);
    }
    return Object.is(currentValue, nextValue);
  });
}

export function buildManagedPersonValues(
  input: ManagedPersonInput,
  active = true
): ProjectPersonValues {
  return buildProjectPersonValues({ ...input, active });
}

export function getManagedPersonChangedFields(
  before: ProjectPersonValues,
  after: ProjectPersonValues
): string[] {
  const changed: string[] = [];
  if (before.displayName !== after.displayName) changed.push("本名（管理用）");
  if (before.attendanceTarget !== after.attendanceTarget) changed.push("出欠管理対象");
  if (before.rehearsalParticipationTypes.join("|") !== after.rehearsalParticipationTypes.join("|")) {
    changed.push("参加する稽古");
  }
  if (before.linkedUserUid !== after.linkedUserUid) changed.push("システム利用者連携");
  if (before.publicNote !== after.publicNote) changed.push("公開備考");
  return changed;
}

export function filterManagedPeople(
  people: readonly ProjectPerson[],
  includeInactive: boolean
): ProjectPerson[] {
  return people.filter((person) => includeInactive || person.active);
}

export function getPersonAssociations(
  personId: string,
  managementName: string,
  cast: readonly CastMember[],
  staff: readonly StaffRole[]
): PersonAssociations {
  const castMembers = cast.filter((member) => member.personId === personId);
  const staffRoles = sortStaffRoles(staff)
    .filter((role) => role.members.some((member) => member.personId === personId))
    .map((role) => role.role.trim() || "役職未設定");
  const castCreditNames = [...new Set(castMembers
    .map((member) => member.displayName?.trim())
    .filter((name): name is string => Boolean(name)))];
  return {
    cast: castMembers.length > 0,
    staff: staffRoles.length > 0,
    castLabels: castMembers.length > 0 && castCreditNames.length === 0
      ? [managementName]
      : castCreditNames,
    staffRoles: [...new Set(staffRoles)],
  };
}

export function sortManagedPeople<Person extends Pick<ProjectPerson, "id" | "displayName">>(
  people: readonly Person[],
  cast: readonly CastMember[],
  staff: readonly StaffRole[],
  sort: ManagedPeopleSort
): Person[] {
  if (sort === "name") {
    return [...people].sort((left, right) => (
      japaneseNameCollator.compare(left.displayName, right.displayName)
      || left.id.localeCompare(right.id)
    ));
  }

  const associations = new Map(people.map((person) => [
    person.id,
    getPersonAssociations(person.id, person.displayName, cast, staff),
  ]));
  const castPosition = new Map<string, number>();
  [...cast]
    .map((member, sourceIndex) => ({ member, sourceIndex }))
    .sort((left, right) => left.member.order - right.member.order || left.sourceIndex - right.sourceIndex)
    .forEach(({ member }, index) => {
      if (member.personId && !castPosition.has(member.personId)) castPosition.set(member.personId, index);
    });
  const staffPosition = new Map<string, number>();
  let nextStaffPosition = 0;
  sortStaffRoles(staff).forEach((role) => sortStaffMembers(role.members).forEach((member) => {
    if (member.personId && !staffPosition.has(member.personId)) {
      staffPosition.set(member.personId, nextStaffPosition);
    }
    nextStaffPosition += 1;
  }));

  function roleRank(person: Person): number {
    const association = associations.get(person.id)!;
    if (sort === "cast_order") {
      if (castPosition.has(person.id)) return 0;
      if (staffPosition.has(person.id)) return 1;
      return 2;
    }
    if (sort === "staff_order") {
      if (staffPosition.has(person.id)) return 0;
      if (castPosition.has(person.id)) return 1;
      return 2;
    }
    if (sort === "cast_first") {
      if (association.cast) return 0;
      if (association.staff) return 1;
      return 2;
    }
    if (sort === "staff_first") {
      if (association.staff) return 0;
      if (association.cast) return 1;
      return 2;
    }
    return 0;
  }

  function listingPosition(person: Person): number {
    if (sort === "cast_order") {
      return castPosition.get(person.id) ?? staffPosition.get(person.id) ?? Number.MAX_SAFE_INTEGER;
    }
    if (sort === "staff_order") {
      return staffPosition.get(person.id) ?? castPosition.get(person.id) ?? Number.MAX_SAFE_INTEGER;
    }
    if (sort === "cast_first") {
      return castPosition.get(person.id) ?? staffPosition.get(person.id) ?? Number.MAX_SAFE_INTEGER;
    }
    if (sort === "staff_first") {
      return staffPosition.get(person.id) ?? castPosition.get(person.id) ?? Number.MAX_SAFE_INTEGER;
    }
    return 0;
  }

  return [...people].sort((left, right) => (
    roleRank(left) - roleRank(right)
    || listingPosition(left) - listingPosition(right)
    || japaneseNameCollator.compare(left.displayName, right.displayName)
    || left.id.localeCompare(right.id)
  ));
}

function activityPayload(
  actor: ActivityActor,
  action: "create" | "update",
  changedFields: string[]
) {
  return {
    actorUid: actor.uid,
    actorName: getActivityActorName(actor),
    action,
    section: "people",
    sectionLabel: "関係者",
    changedFields,
    createdAt: serverTimestamp(),
  };
}

export async function createProjectPerson(
  projectId: string,
  input: ManagedPersonInput,
  actor: ActivityActor,
  firestore?: Firestore
): Promise<string> {
  const values = buildManagedPersonValues(input, true);
  const compatValues = participantValues(values);
  const database = await resolveFirestore(firestore);
  const projectRef = doc(database, "projects", projectId);
  const personRef = doc(collection(projectRef, "people"));
  const participantRef = doc(projectRef, "participants", personRef.id);
  const activityRef = doc(collection(projectRef, "activityLogs"));

  await runTransaction(database, async (transaction) => {
    const [person, participant] = await Promise.all([
      transaction.get(personRef),
      transaction.get(participantRef),
    ]);
    if (person.exists() || participant.exists()) throw new Error("関係者IDが重複しています");
    await synchronizeParticipantLinkedUser(
      transaction,
      projectRef,
      personRef.id,
      null,
      values.linkedUserUid
    );
    const metadata = {
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      createdByUid: actor.uid,
      updatedByUid: actor.uid,
    };
    transaction.set(personRef, { ...values, ...metadata });
    transaction.set(participantRef, { ...compatValues, ...metadata });
    transaction.set(activityRef, activityPayload(actor, "create", [`関係者を追加（${values.displayName}）`]));
  });
  return personRef.id;
}

export async function updateProjectPerson(
  projectId: string,
  personId: string,
  input: ManagedPersonInput,
  actor: ActivityActor,
  firestore?: Firestore
): Promise<boolean> {
  const database = await resolveFirestore(firestore);
  const projectRef = doc(database, "projects", projectId);
  const personRef = doc(projectRef, "people", personId);
  const participantRef = doc(projectRef, "participants", personId);
  const activityRef = doc(collection(projectRef, "activityLogs"));

  return runTransaction(database, async (transaction) => {
    const [personSnapshot, participantSnapshot] = await Promise.all([
      transaction.get(personRef),
      transaction.get(participantRef),
    ]);
    if (!personSnapshot.exists() && !participantSnapshot.exists()) throw new Error("関係者が見つかりません");

    const source = personSnapshot.exists() ? personSnapshot.data() : participantSnapshot.data()!;
    const current = buildProjectPersonValues({
      displayName: typeof source.displayName === "string" ? source.displayName : "",
      attendanceTarget: personSnapshot.exists() ? source.attendanceTarget === true : source.active === true,
      specialPractice: source.specialPractice,
      rehearsalParticipationTypes: source.rehearsalParticipationTypes,
      linkedUserUid: typeof source.linkedUserUid === "string" ? source.linkedUserUid : null,
      publicNote: typeof source.publicNote === "string" ? source.publicNote : "",
      active: personSnapshot.exists() ? source.active === true : source.active !== false,
    });
    const values = buildManagedPersonValues(input, current.active);
    const changedFields = getManagedPersonChangedFields(current, values);
    const compatValues = participantValues(values);
    const compatChanged = !participantSnapshot.exists() || !sameFields(
      participantSnapshot.data(),
      compatValues,
      ["displayName", "specialPractice", "rehearsalParticipationTypes", "linkedUserUid", "publicNote", "active"]
    );
    if (changedFields.length === 0 && !compatChanged) return false;

    const currentLinkedUserUid = participantSnapshot.exists()
      ? (typeof participantSnapshot.data().linkedUserUid === "string" ? participantSnapshot.data().linkedUserUid : null)
      : null;
    await synchronizeParticipantLinkedUser(
      transaction,
      projectRef,
      personId,
      currentLinkedUserUid,
      values.linkedUserUid
    );

    if (personSnapshot.exists()) {
      transaction.update(personRef, {
        ...values,
        updatedAt: serverTimestamp(),
        updatedByUid: actor.uid,
      });
    } else {
      transaction.set(personRef, {
        ...values,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdByUid: actor.uid,
        updatedByUid: actor.uid,
      });
    }
    if (participantSnapshot.exists()) {
      transaction.update(participantRef, {
        ...compatValues,
        updatedAt: serverTimestamp(),
        updatedByUid: actor.uid,
      });
    } else {
      transaction.set(participantRef, {
        ...compatValues,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        createdByUid: actor.uid,
        updatedByUid: actor.uid,
      });
    }
    transaction.set(activityRef, activityPayload(
      actor,
      personSnapshot.exists() ? "update" : "create",
      changedFields.length > 0 ? changedFields : ["互換参加者情報"]
    ));
    return true;
  });
}

export async function setProjectPersonEnded(
  projectId: string,
  personId: string,
  ended: boolean,
  actor: ActivityActor,
  firestore?: Firestore
): Promise<boolean> {
  const database = await resolveFirestore(firestore);
  const projectRef = doc(database, "projects", projectId);
  const personRef = doc(projectRef, "people", personId);
  const participantRef = doc(projectRef, "participants", personId);
  const activityRef = doc(collection(projectRef, "activityLogs"));

  return runTransaction(database, async (transaction) => {
    const [personSnapshot, participantSnapshot] = await Promise.all([
      transaction.get(personRef),
      transaction.get(participantRef),
    ]);
    if (!personSnapshot.exists() && !participantSnapshot.exists()) throw new Error("関係者が見つかりません");

    const source = personSnapshot.exists() ? personSnapshot.data() : participantSnapshot.data()!;
    const current = buildProjectPersonValues({
      displayName: typeof source.displayName === "string" ? source.displayName : "",
      attendanceTarget: personSnapshot.exists() ? source.attendanceTarget === true : source.active === true,
      specialPractice: source.specialPractice,
      rehearsalParticipationTypes: source.rehearsalParticipationTypes,
      linkedUserUid: typeof source.linkedUserUid === "string" ? source.linkedUserUid : null,
      publicNote: typeof source.publicNote === "string" ? source.publicNote : "",
      active: personSnapshot.exists() ? source.active === true : source.active !== false,
    });
    const active = !ended;
    if (current.active === active) return false;

    const values = { ...current, active };
    const compatValues = participantValues(values);
    const metadata = { updatedAt: serverTimestamp(), updatedByUid: actor.uid };
    if (personSnapshot.exists()) {
      transaction.update(personRef, { active, ...metadata });
    } else {
      transaction.set(personRef, {
        ...values,
        createdAt: serverTimestamp(),
        ...metadata,
        createdByUid: actor.uid,
      });
    }
    if (participantSnapshot.exists()) {
      transaction.update(participantRef, { active: compatValues.active, ...metadata });
    } else {
      transaction.set(participantRef, {
        ...compatValues,
        createdAt: serverTimestamp(),
        ...metadata,
        createdByUid: actor.uid,
      });
    }
    transaction.set(activityRef, activityPayload(
      actor,
      "update",
      [ended ? "終了済みにする" : "終了済みを解除"]
    ));
    return true;
  });
}
