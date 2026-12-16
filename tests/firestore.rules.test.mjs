import { readFile } from "node:fs/promises";
import { deepStrictEqual, strictEqual } from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  arrayRemove,
  arrayUnion,
  collection,
  collectionGroup,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from "firebase/firestore";

const testProjectId = "seisakuboard-rules-test";
const projectId = "performance-a";
const ownerUid = "owner-a";
const editorUid = "editor-a";
const viewerUid = "viewer-a";
const outsiderUid = "outsider-a";
const invitedUid = "invitee-a";
const invitedEmail = "invitee-a@example.test";

let testEnv;

function firestoreFor(uid) {
  return uid
    ? testEnv.authenticatedContext(uid, { email: `${uid}@example.test`, email_verified: true }).firestore()
    : testEnv.unauthenticatedContext().firestore();
}

function firestoreForEmail(uid, email) {
  return testEnv.authenticatedContext(uid, { email, email_verified: true }).firestore();
}

function projectRef(db, id = projectId) {
  return doc(db, "projects", id);
}

function memberRef(db, uid, id = projectId) {
  return doc(db, "projects", id, "members", uid);
}

function taskRef(db, id = "task-a", targetProjectId = projectId) {
  return doc(db, "projects", targetProjectId, "tasks", id);
}

function customTaskData(uid, overrides = {}) {
  return {
    title: "追加タスク", stage: "", category_parent: "制作", category_child: "",
    dueDate: "", status: "not-started", priority: "normal", assigneeUid: "",
    assigneeName: "", note: "", source: "custom", done: false,
    createdAt: serverTimestamp(), createdByUid: uid,
    updatedAt: serverTimestamp(), updatedByUid: uid,
    ...overrides,
  };
}

function rehearsalRef(db, id = "rehearsal-a", targetProjectId = projectId) {
  return doc(db, "projects", targetProjectId, "rehearsals", id);
}

function externalPerformanceRef(db, id = "external-a", targetProjectId = projectId) {
  return doc(db, "projects", targetProjectId, "externalPerformances", id);
}

function externalPerformanceData(uid, overrides = {}) {
  return {
    organizationName: "外部劇団", performanceName: "秋公演", startDate: "2026-11-15", endDate: "",
    venue: "外部劇場", contact: "", contactMethod: "", contactPerson: "", note: "", insertion: null,
    revision: 0, createdAt: serverTimestamp(), updatedAt: serverTimestamp(), createdByUid: uid, updatedByUid: uid,
    ...overrides,
  };
}

function flyerRef(db, id = "flyer-a", targetProjectId = projectId) {
  return doc(db, "projects", targetProjectId, "flyers", id);
}

function flyerData(uid, overrides = {}) {
  return {
    name: "本番チラシ", enabled: true, size: "A4", sides: "double", quantity: 500,
    printer: "印刷会社", submissionPlannedDate: "2026-11-01", submissionDate: "2026-11-02",
    deliveryPlannedDate: "2026-11-08", deliveryDate: "2026-11-09", printCost: 10000, order: 10,
    revision: 0, createdAt: serverTimestamp(), updatedAt: serverTimestamp(), createdByUid: uid, updatedByUid: uid,
    ...overrides,
  };
}

function productionAssetRef(db, id = "asset-a", targetProjectId = projectId) {
  return doc(db, "projects", targetProjectId, "assets", id);
}

function productionAssetData(uid, overrides = {}) {
  return {
    name: "メインビジュアル", type: "flyer", url: "", note: "", revision: 0,
    createdAt: serverTimestamp(), updatedAt: serverTimestamp(), createdByUid: uid, updatedByUid: uid,
    ...overrides,
  };
}

function rehearsalData(uid, overrides = {}) {
  return {
    startAt: new Date("2026-11-15T04:00:00Z"),
    endAt: new Date("2026-11-15T07:00:00Z"),
    type: "acting",
    customType: "",
    venue: "会議室A",
    content: "立ち稽古",
    note: "",
    revision: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    createdByUid: uid,
    updatedByUid: uid,
    ...overrides,
  };
}

function participantRef(db, id = "participant-a", targetProjectId = projectId) {
  return doc(db, "projects", targetProjectId, "participants", id);
}

function participantLinkedUserRef(db, uid = editorUid, targetProjectId = projectId) {
  return doc(db, "projects", targetProjectId, "participantLinkedUsers", uid);
}

function participantData(uid, overrides = {}) {
  return {
    displayName: "参加者A",
    specialPractice: "none",
    linkedUserUid: null,
    publicNote: "公開備考",
    active: true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    createdByUid: uid,
    updatedByUid: uid,
    ...overrides,
  };
}

function personRef(db, id = "participant-a", targetProjectId = projectId) {
  return doc(db, "projects", targetProjectId, "people", id);
}

function personData(uid, overrides = {}) {
  return {
    displayName: "人物A",
    attendanceTarget: true,
    specialPractice: "none",
    linkedUserUid: null,
    publicNote: "公開備考",
    active: true,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    createdByUid: uid,
    updatedByUid: uid,
    ...overrides,
  };
}

function attendanceRef(db, date = "2026-11-03", participantId = "participant-a", targetProjectId = projectId) {
  return doc(db, "projects", targetProjectId, "attendanceRecords", `${date}_${participantId}`);
}

function attendanceData(uid, overrides = {}) {
  return {
    participantId: "participant-a",
    date: "2026-11-03",
    status: "attending",
    availableFrom: "13:00",
    availableUntil: "16:30",
    publicNote: "途中参加",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    createdByUid: uid,
    updatedByUid: uid,
    ...overrides,
  };
}

function tokyoDateAfter(days) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  const base = new Date(Date.UTC(Number(value.year), Number(value.month) - 1, Number(value.day)));
  base.setUTCDate(base.getUTCDate() + days);
  return base.toISOString().slice(0, 10);
}

async function createAttendanceParticipant(db, id = "participant-a") {
  return setDoc(participantRef(db, id), participantData(ownerUid));
}

async function createLinkedParticipant(db, actorUid, participantId, linkedUserUid) {
  const batch = writeBatch(db);
  batch.set(participantRef(db, participantId), participantData(actorUid, { linkedUserUid }));
  batch.set(participantLinkedUserRef(db, linkedUserUid), { participantId });
  return batch.commit();
}

function activityRef(db, id = "activity-a", targetProjectId = projectId) {
  return doc(db, "projects", targetProjectId, "activityLogs", id);
}

function activityData(actorUid, action = "update") {
  return {
    actorUid,
    actorName: "テストユーザー",
    action,
    section: "production.flyer",
    sectionLabel: "チラシ・ポスター",
    changedFields: ["部数"],
    createdAt: serverTimestamp(),
  };
}

function taskEventRef(db, id = "task-event-a", targetProjectId = projectId) {
  return doc(db, "projects", targetProjectId, "taskEvents", id);
}

function taskEventData(userUid, overrides = {}) {
  return {
    taskId: "standard:flyer:information:proofread",
    taskSource: "standard",
    section: "flyer",
    eventType: "taskCompleted",
    beforeStatus: "not_started",
    afterStatus: "completed",
    occurredAt: serverTimestamp(),
    userUid,
    taskTitle: "校正",
    performanceDateSnapshot: "2026-11-15",
    ...overrides,
  };
}

function inviteRef(db, email = invitedEmail, targetProjectId = projectId) {
  return doc(db, "projects", targetProjectId, "memberInvites", email);
}

function reservationRef(db, id = "reservation-a", targetProjectId = projectId) {
  return doc(db, "projects", targetProjectId, "userLinkReservations", id);
}

function reservationLockRef(db, personId = "participant-a", targetProjectId = projectId) {
  return doc(db, "projects", targetProjectId, "userLinkReservationLocks", personId);
}

function inviteData(email = invitedEmail, role = "editor") {
  return {
    projectId,
    projectName: "Test performance",
    email,
    role,
    invitedByUid: ownerUid,
    invitedByName: "Owner",
    status: "pending",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
    acceptedAt: null,
    emailStatus: "not_sent",
    emailSentAt: null,
    emailLastError: null,
    emailSendCount: 0,
    emailLastAttemptAt: null,
  };
}

async function claimInvite(db, uid = invitedUid, email = invitedEmail, role = "editor", mutateProject = undefined, requirePending = true) {
  const invitation = inviteRef(db, email);
  const project = projectRef(db);
  const member = memberRef(db, uid);
  return runTransaction(db, async (transaction) => {
    const inviteSnapshot = await transaction.get(invitation);
    if (!inviteSnapshot.exists() || (requirePending && inviteSnapshot.data().status !== "pending")) throw new Error("invite not pending");
    transaction.update(project, mutateProject ?? { memberUids: arrayUnion(uid) });
    transaction.set(member, {
      uid,
      role,
      displayName: "Invited User",
      email,
      joinedAt: serverTimestamp(),
      profileUpdatedAt: serverTimestamp(),
    });
    transaction.update(invitation, {
      status: "accepted",
      acceptedAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  });
}

function feedbackRef(db, id = "feedback-a", targetProjectId = projectId) {
  return doc(db, "projects", targetProjectId, "feedback", id);
}

function feedbackData(reporterUid, reporterRole) {
  return {
    type: "bug",
    body: "保存時にエラーが出ました",
    status: "unreviewed",
    reporterUid,
    reporterName: "テストユーザー",
    reporterRole,
    currentPath: `/projects/${projectId}/production/flyer`,
    pageLabel: "チラシ・ポスター",
    adminNote: "",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

async function seedProject() {
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    await setDoc(projectRef(db), {
      title: "Test performance",
      memberUids: [ownerUid, editorUid, viewerUid],
      production: { venue: { note: "seed" } },
    });
    for (const [uid, role] of [
      [ownerUid, "owner"],
      [editorUid, "editor"],
      [viewerUid, "viewer"],
    ]) {
      await setDoc(memberRef(db, uid), { uid, role, email: `${uid}@example.test` });
    }
    await setDoc(taskRef(db), {
      ...customTaskData(ownerUid), createdAt: new Date(), updatedAt: new Date(),
    });
  });
}

before(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: testProjectId,
    firestore: { rules: await readFile("firestore.rules", "utf8") },
  });
});

beforeEach(async () => {
  await testEnv.clearFirestore();
  await seedProject();
});

after(async () => {
  await testEnv.cleanup();
});

describe("unauthenticated access", () => {
  it("denies project document and list reads", async () => {
    const db = firestoreFor();
    await assertFails(getDoc(projectRef(db)));
    await assertFails(getDocs(collection(db, "projects")));
    await assertFails(getDoc(memberRef(db, ownerUid)));
  });

  it("denies project, task, and member writes", async () => {
    const db = firestoreFor();
    await assertFails(setDoc(projectRef(db, "unauth-project"), { title: "No", memberUids: [] }));
    await assertFails(setDoc(taskRef(db, "unauth-task"), { title: "No" }));
    await assertFails(setDoc(memberRef(db, "unauth-user"), { uid: "unauth-user", role: "owner" }));
  });
});

describe("non-member access", () => {
  it("denies project, task, and member reads", async () => {
    const db = firestoreFor(outsiderUid);
    await assertFails(getDoc(projectRef(db)));
    await assertFails(getDoc(taskRef(db)));
    await assertFails(getDocs(collection(db, "projects", projectId, "members")));
  });

  it("denies edits and member management", async () => {
    const db = firestoreFor(outsiderUid);
    await assertFails(updateDoc(projectRef(db), { title: "No" }));
    await assertFails(updateDoc(projectRef(db), { "production.venue.note": "No", "revisions.venue": 1 }));
    await assertFails(updateDoc(taskRef(db), { done: true }));
    await assertFails(setDoc(memberRef(db, outsiderUid), { uid: outsiderUid, role: "viewer" }));
  });
});

describe("viewer role", () => {
  it("reads the project, production data, and tasks", async () => {
    const db = firestoreFor(viewerUid);
    const project = await assertSucceeds(getDoc(projectRef(db)));
    await assertSucceeds(getDoc(taskRef(db)));
    await assertSucceeds(getDocs(collection(db, "projects", projectId, "tasks")));
    if (project.data()?.production?.venue?.note !== "seed") {
      throw new Error("production data was not readable");
    }
  });

  it("cannot edit project, production data, tasks, members, or delete the project", async () => {
    const db = firestoreFor(viewerUid);
    await assertFails(updateDoc(projectRef(db), { title: "No" }));
    await assertFails(updateDoc(projectRef(db), { "production.venue.note": "No", "revisions.venue": 1 }));
    await assertFails(updateDoc(taskRef(db), { done: true }));
    await assertFails(setDoc(memberRef(db, outsiderUid), { uid: outsiderUid, role: "viewer" }));
    await assertFails(deleteDoc(projectRef(db)));
  });
});

describe("project member privacy", () => {
  const members = (db, id = projectId) => collection(db, "projects", id, "members");

  it("lets a viewer get only their own member document and keeps shared project data readable", async () => {
    const db = firestoreFor(viewerUid);
    const own = await assertSucceeds(getDoc(memberRef(db, viewerUid)));
    strictEqual(own.data()?.email, `${viewerUid}@example.test`);
    await assertFails(getDoc(memberRef(db, ownerUid)));
    await assertFails(getDoc(memberRef(db, editorUid)));
    await assertFails(getDocs(members(db)));
    await assertFails(getDocs(query(members(db), where("uid", "==", viewerUid))));
    for (const collectionName of ["people", "participants", "rehearsals", "attendanceRecords", "tasks"]) {
      await assertSucceeds(getDocs(collection(db, "projects", projectId, collectionName)));
    }
  });

  it("allows the target project's owner and editor to get and list members", async () => {
    for (const uid of [ownerUid, editorUid]) {
      const db = firestoreFor(uid);
      const viewer = await assertSucceeds(getDoc(memberRef(db, viewerUid)));
      strictEqual(viewer.data()?.email, `${viewerUid}@example.test`);
      strictEqual((await assertSucceeds(getDocs(members(db)))).size, 3);
    }
  });

  it("denies member reads to unauthenticated users and users without target-project membership", async () => {
    for (const uid of [undefined, outsiderUid]) {
      const db = firestoreFor(uid);
      await assertFails(getDoc(memberRef(db, ownerUid)));
      await assertFails(getDocs(members(db)));
    }
  });

  it("does not carry owner permission from another project into the target project", async () => {
    const otherProjectId = "member-privacy-other";
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(projectRef(db, otherProjectId), { title: "Other project", memberUids: [outsiderUid, viewerUid] });
      for (const uid of [outsiderUid, viewerUid]) {
        await setDoc(memberRef(db, uid, otherProjectId), { uid, role: "owner", email: `${uid}@example.test` });
      }
    });
    for (const uid of [outsiderUid, viewerUid]) {
      const db = firestoreFor(uid);
      await assertSucceeds(getDocs(members(db, otherProjectId)));
      await assertFails(getDoc(memberRef(db, editorUid)));
      await assertFails(getDocs(members(db)));
    }
  });
});

describe("editor role", () => {
  it("reads and edits normal fields, production data, and tasks", async () => {
    const db = firestoreFor(editorUid);
    await assertSucceeds(getDoc(projectRef(db)));
    await assertSucceeds(updateDoc(projectRef(db), { title: "Edited" }));
    await assertSucceeds(updateDoc(projectRef(db), { "production.venue.note": "Edited", "revisions.venue": 1 }));
    await assertSucceeds(updateDoc(taskRef(db), {
      done: true, status: "complete", updatedAt: serverTimestamp(), updatedByUid: editorUid,
    }));
  });

  it("cannot change membership, delete the project, or self-escalate", async () => {
    const db = firestoreFor(editorUid);
    await assertFails(updateDoc(projectRef(db), { memberUids: arrayUnion(outsiderUid) }));
    await assertFails(setDoc(memberRef(db, outsiderUid), { uid: outsiderUid, role: "viewer" }));
    await assertFails(updateDoc(memberRef(db, editorUid), { role: "owner" }));
    await assertFails(deleteDoc(memberRef(db, viewerUid)));
    await assertFails(deleteDoc(projectRef(db)));
  });
});

describe("owner role", () => {
  it("lists only the projects available to each owner, editor, and viewer", async () => {
    const listProjectId = "owner-list-project";
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(projectRef(db, listProjectId), {
        title: "Owner list performance",
        memberUids: [ownerUid],
      });
      await setDoc(memberRef(db, ownerUid, listProjectId), {
        uid: ownerUid,
        role: "owner",
        email: `${ownerUid}@example.test`,
      });
    });

    for (const [uid, expectedIds] of [
      [ownerUid, [listProjectId, projectId]],
      [editorUid, [projectId]],
      [viewerUid, [projectId]],
    ]) {
      const db = firestoreFor(uid);
      const snapshot = await assertSucceeds(getDocs(query(
        collection(db, "projects"),
        where("memberUids", "array-contains", uid),
      )));
      deepStrictEqual(snapshot.docs.map((project) => project.id).sort(), expectedIds.sort());
    }
  });

  it("returns no projects for a non-member using the same memberUids query", async () => {
    const db = firestoreFor(outsiderUid);
    const snapshot = await assertSucceeds(getDocs(query(
      collection(db, "projects"),
      where("memberUids", "array-contains", outsiderUid),
    )));
    strictEqual(snapshot.empty, true);
  });

  it("reads and edits project, production data, and tasks", async () => {
    const db = firestoreFor(ownerUid);
    await assertSucceeds(getDoc(projectRef(db)));
    await assertSucceeds(updateDoc(projectRef(db), { title: "Owner edit" }));
    await assertSucceeds(updateDoc(projectRef(db), { "production.venue.note": "Owner edit", "revisions.venue": 1 }));
    await assertSucceeds(updateDoc(taskRef(db), {
      done: true, status: "complete", updatedAt: serverTimestamp(), updatedByUid: ownerUid,
    }));
  });

  it("adds a member, updates its role, and removes it with consistent batches", async () => {
    const db = firestoreFor(ownerUid);
    const addBatch = writeBatch(db);
    addBatch.set(memberRef(db, outsiderUid), { uid: outsiderUid, role: "viewer" });
    addBatch.update(projectRef(db), { memberUids: arrayUnion(outsiderUid) });
    await assertSucceeds(addBatch.commit());
    await assertSucceeds(updateDoc(memberRef(db, outsiderUid), { role: "editor", updatedAt: serverTimestamp() }));
    const removeBatch = writeBatch(db);
    removeBatch.delete(memberRef(db, outsiderUid));
    removeBatch.update(projectRef(db), { memberUids: arrayRemove(outsiderUid) });
    await assertSucceeds(removeBatch.commit());
    await assertFails(getDoc(projectRef(firestoreFor(outsiderUid))));
  });

  it("rejects inconsistent member document and memberUids changes", async () => {
    const db = firestoreFor(ownerUid);
    await assertFails(setDoc(memberRef(db, outsiderUid), { uid: outsiderUid, role: "viewer" }));
    await assertFails(updateDoc(projectRef(db), { memberUids: arrayUnion(outsiderUid) }));
    await assertFails(deleteDoc(memberRef(db, viewerUid)));
    await assertFails(updateDoc(projectRef(db), { memberUids: arrayRemove(viewerUid) }));
  });

  it("cannot demote or remove itself, so an owner cannot reduce owners to zero", async () => {
    const db = firestoreFor(ownerUid);
    await assertFails(updateDoc(memberRef(db, ownerUid), { role: "editor" }));
    await assertFails(deleteDoc(memberRef(db, ownerUid)));
  });

  it("deletes tasks and then the project", async () => {
    const db = firestoreFor(ownerUid);
    await assertSucceeds(deleteDoc(taskRef(db)));
    await assertSucceeds(deleteDoc(projectRef(db)));
  });
});

describe("new project bootstrap", () => {
  const organizationId = "bootstrap-org";
  beforeEach(async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(doc(db, "organizations", organizationId), { name: "Bootstrap fixture", active: true });
      await setDoc(doc(db, "organizations", organizationId, "organizationMembers", ownerUid), { uid: ownerUid, role: "admin" });
    });
  });
  it("allows one batch containing the creator as the sole owner", async () => {
    const db = firestoreFor(ownerUid);
    const id = "valid-bootstrap";
    const batch = writeBatch(db);
    batch.set(projectRef(db, id), { title: "New", organizationId, memberUids: [ownerUid] });
    batch.set(memberRef(db, ownerUid, id), { uid: ownerUid, role: "owner" });
    await assertSucceeds(batch.commit());
  });

  it("denies project creation without the owner member document", async () => {
    const db = firestoreFor(ownerUid);
    await assertFails(setDoc(projectRef(db, "missing-member"), { title: "No", organizationId, memberUids: [ownerUid] }));
  });

  it("denies an empty or different memberUids bootstrap", async () => {
    for (const [id, memberUids] of [["empty-members", []], ["different-member", [outsiderUid]]]) {
      const db = firestoreFor(ownerUid);
      const batch = writeBatch(db);
      batch.set(projectRef(db, id), { title: "No", organizationId, memberUids });
      batch.set(memberRef(db, ownerUid, id), { uid: ownerUid, role: "owner" });
      await assertFails(batch.commit());
    }
  });

  it("denies making a different user the bootstrap owner", async () => {
    const db = firestoreFor(ownerUid);
    const id = "different-owner";
    const batch = writeBatch(db);
    batch.set(projectRef(db, id), { title: "No", organizationId, memberUids: [outsiderUid] });
    batch.set(memberRef(db, outsiderUid, id), { uid: outsiderUid, role: "owner" });
    await assertFails(batch.commit());
  });

  it("denies bootstrap with a non-owner creator member", async () => {
    const db = firestoreFor(ownerUid);
    const id = "editor-bootstrap";
    const batch = writeBatch(db);
    batch.set(projectRef(db, id), { title: "No", organizationId, memberUids: [ownerUid] });
    batch.set(memberRef(db, ownerUid, id), { uid: ownerUid, role: "editor" });
    await assertFails(batch.commit());
  });
});

describe("organization isolation", () => {
  const org = (db, id) => doc(db, "organizations", id);
  const orgMember = (db, id, uid) => doc(db, "organizations", id, "organizationMembers", uid);
  const orgA = "fixture-org-a";
  const orgB = "fixture-org-b";
  beforeEach(async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await Promise.all([
        setDoc(org(db, orgA), { name: "Fixture A", active: true }),
        setDoc(org(db, orgB), { name: "Fixture B", active: true }),
        setDoc(org(db, "inactive-org"), { name: "Inactive", active: false }),
        setDoc(orgMember(db, "inactive-org", ownerUid), { uid: ownerUid, role: "admin" }),
        setDoc(orgMember(db, orgA, ownerUid), { uid: ownerUid, role: "admin" }),
        setDoc(orgMember(db, orgA, viewerUid), { uid: viewerUid, role: "member" }),
        setDoc(orgMember(db, orgB, outsiderUid), { uid: outsiderUid, role: "admin" }),
        setDoc(projectRef(db, "private-a"), { organizationId: orgA, memberUids: [editorUid, viewerUid] }),
        setDoc(memberRef(db, editorUid, "private-a"), { uid: editorUid, role: "owner", email: "owner@example.test" }),
        setDoc(memberRef(db, viewerUid, "private-a"), { uid: viewerUid, role: "viewer" }),
        setDoc(taskRef(db, "private-task", "private-a"), customTaskData(editorUid)),
        setDoc(projectRef(db, "private-b"), { organizationId: orgB, memberUids: [outsiderUid, viewerUid] }),
        setDoc(memberRef(db, outsiderUid, "private-b"), { uid: outsiderUid, role: "owner" }),
        setDoc(memberRef(db, viewerUid, "private-b"), { uid: viewerUid, role: "viewer" }),
        setDoc(projectRef(db, "unbootstrapped"), { memberUids: [ownerUid] }),
      ]);
    });
  });

  it("keeps organization data private and blocks client role changes", async () => {
    const admin = firestoreFor(ownerUid);
    const member = firestoreFor(viewerUid);
    await assertSucceeds(getDoc(org(admin, orgA)));
    await assertSucceeds(getDoc(org(member, orgA)));
    await assertSucceeds(getDoc(orgMember(member, orgA, viewerUid)));
    await assertFails(getDoc(org(admin, orgB)));
    await assertFails(getDoc(org(firestoreFor(), orgA)));
    await assertFails(getDocs(collection(admin, "organizations")));
    await assertFails(getDoc(orgMember(member, orgA, ownerUid)));
    await assertFails(updateDoc(orgMember(member, orgA, viewerUid), { role: "admin" }));
    await assertFails(setDoc(orgMember(admin, orgB, ownerUid), { uid: ownerUid, role: "admin" }));
    await assertFails(updateDoc(org(admin, orgA), { active: false }));
    // Migration metadata is private even to an organization admin.
    const receipt = (db) => doc(db, "organizationMigrationReceipts", "private-fixture");
    await testEnv.withSecurityRulesDisabled(async (context) => setDoc(receipt(context.firestore()), { organizationId: orgA }));
    await assertFails(getDoc(receipt(admin)));
    await assertFails(getDoc(receipt(firestoreFor())));
    await assertFails(setDoc(receipt(admin), { organizationId: orgB }));
    await assertFails(getDoc(doc(admin, "organizations", orgA, "members", ownerUid)));
  });

  it("requires an active organization and its admin for a new project", async () => {
    for (const [uid, organizationId] of [[ownerUid, orgB], [viewerUid, orgA], [ownerUid, "inactive-org"], [ownerUid, "missing-org"], [ownerUid, undefined]]) {
      const db = firestoreFor(uid);
      const batch = writeBatch(db);
      batch.set(projectRef(db, "denied-org-create"), {
        title: "No", memberUids: [uid], ...(organizationId ? { organizationId } : {}),
      });
      batch.set(memberRef(db, uid, "denied-org-create"), { uid, role: "owner" });
      await assertFails(batch.commit());
    }
    const admin = firestoreFor(ownerUid);
    await assertFails(setDoc(memberRef(admin, ownerUid, "unbootstrapped"), { uid: ownerUid, role: "owner" }));
  });

  it("keeps project permissions separate and allows membership in two organizations' projects", async () => {
    const admin = firestoreFor(ownerUid);
    const projectOwner = firestoreFor(editorUid);
    const viewer = firestoreFor(viewerUid);
    await assertFails(getDoc(projectRef(admin, "private-a")));
    await assertFails(getDoc(taskRef(admin, "private-task", "private-a")));
    await assertFails(getDocs(collection(admin, "projects", "private-a", "members")));
    await assertFails(getDoc(org(projectOwner, orgA)));
    await assertSucceeds(updateDoc(projectRef(projectOwner, "private-a"), { title: "Approved" }));
    for (const id of ["private-a", "private-b"]) {
      await assertSucceeds(getDoc(projectRef(viewer, id)));
      await assertSucceeds(getDoc(memberRef(viewer, viewerUid, id)));
      await assertFails(getDocs(collection(viewer, "projects", id, "members")));
    }
    await assertFails(getDoc(memberRef(viewer, editorUid, "private-a")));
    const projects = await assertSucceeds(getDocs(query(collection(viewer, "projects"), where("memberUids", "array-contains", viewerUid))));
    deepStrictEqual(projects.docs.map(({ id }) => id).sort(), ["private-a", "private-b", projectId].sort());
  });

  it("does not allow clients to assign, replace or delete organizationId even as project owners", async () => {
    const owner = firestoreFor(editorUid);
    await assertFails(updateDoc(projectRef(owner, "private-a"), { organizationId: orgB }));
    await assertFails(updateDoc(projectRef(owner, "private-a"), { organizationId: deleteField() }));
    const legacyOwner = firestoreFor(ownerUid);
    await assertFails(updateDoc(projectRef(legacyOwner), { organizationId: orgA }));
    await assertSucceeds(updateDoc(projectRef(legacyOwner), { title: "Legacy remains editable" }));
  });
});

describe("section revisions", () => {
  it("treats a missing revision as zero and permits exactly one matching increment", async () => {
    const db = firestoreFor(editorUid);
    await assertSucceeds(updateDoc(projectRef(db), {
      "production.flyer.flyer.quantity": 100,
      "revisions.flyer": 1,
    }));
    const project = await getDoc(projectRef(db));
    strictEqual(project.data()?.revisions?.flyer, 1);
  });

  it("accepts the matching independent revision for all seven protected sections", async () => {
    const db = firestoreFor(ownerUid);
    for (const update of [
      { performanceInfo: { title: "Title" }, "revisions.performanceInfo": 1 },
      { "production.venue.note": "Venue", "revisions.venue": 1 },
      { "production.flyer.flyer.quantity": 100, "revisions.flyer": 1 },
      { "production.web.channels.website": true, "revisions.web": 1 },
      { "production.tickets.methods.online": true, "revisions.ticket": 1 },
      { "production.reception.basic.gatheringTime": "17:00", "revisions.reception": 1 },
      { "production.accounting.tasks": [], "revisions.accounting": 1 },
    ]) {
      await assertSucceeds(updateDoc(projectRef(db), update));
    }
  });

  it("rejects missing, skipped, unrelated, and multi-section revision changes", async () => {
    const db = firestoreFor(ownerUid);
    await assertFails(updateDoc(projectRef(db), { "production.flyer.flyer.quantity": 100 }));
    await assertFails(updateDoc(projectRef(db), { "production.flyer.flyer.quantity": 100, "revisions.flyer": 2 }));
    await assertFails(updateDoc(projectRef(db), { "production.flyer.flyer.quantity": 100, "revisions.accounting": 1 }));
    await assertFails(updateDoc(projectRef(db), {
      "production.flyer.flyer.quantity": 100,
      "production.accounting.tasks": [],
      "revisions.flyer": 1,
      "revisions.accounting": 1,
    }));
    await assertFails(updateDoc(projectRef(db), { "revisions.flyer": 1 }));
  });
});

describe("external performances", () => {
  it("worker field is optional and accepted only as single-line carry-in work text", async () => {
    const db = firestoreFor(ownerUid);
    const insertion = { method: "with_work", dateTimeText: "", postalAddress: "", postalRecipient: "",
      postalArrivalText: "", note: "", status: "confirmed" };
    for (const [id, extra] of [["empty", {}], ["workers", { workers: "田中、西村" }]]) {
      await assertSucceeds(setDoc(externalPerformanceRef(db, id), externalPerformanceData(ownerUid, { insertion: { ...insertion, ...extra } })));
    }
    for (const [id, extra] of [["postal", { method: "postal", workers: "田中" }], ["nonstring", { workers: 10 }],
      ["multiline", { workers: "田中\n西村" }], ["long", { workers: "a".repeat(201) }]]) {
      await assertFails(setDoc(externalPerformanceRef(db, id), externalPerformanceData(ownerUid, { insertion: { ...insertion, ...extra } })));
    }
  });
  it("allows owners and editors to create, edit, and delete", async () => {
    for (const uid of [ownerUid, editorUid]) {
      const db = firestoreFor(uid);
      const ref = externalPerformanceRef(db, `external-${uid}`);
      await assertSucceeds(setDoc(ref, externalPerformanceData(uid)));
      await assertSucceeds(updateDoc(ref, { venue: "変更後の会場", revision: 1, updatedAt: serverTimestamp(), updatedByUid: uid }));
      await assertSucceeds(deleteDoc(ref));
    }
  });

  it("keeps viewers read-only and denies nonmembers", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(externalPerformanceRef(context.firestore()), externalPerformanceData(ownerUid));
    });
    const viewerDb = firestoreFor(viewerUid);
    await assertSucceeds(getDoc(externalPerformanceRef(viewerDb)));
    await assertFails(setDoc(externalPerformanceRef(viewerDb, "viewer-create"), externalPerformanceData(viewerUid)));
    await assertFails(updateDoc(externalPerformanceRef(viewerDb), { venue: "変更不可" }));
    await assertFails(deleteDoc(externalPerformanceRef(viewerDb)));
    const outsiderDb = firestoreFor(outsiderUid);
    await assertFails(getDoc(externalPerformanceRef(outsiderDb)));
    await assertFails(setDoc(externalPerformanceRef(outsiderDb, "outsider-create"), externalPerformanceData(outsiderUid)));
    const publicDb = firestoreFor();
    await assertFails(getDoc(externalPerformanceRef(publicDb)));
    await assertFails(setDoc(externalPerformanceRef(publicDb, "public-create"), externalPerformanceData("public")));
  });

  it("isolates each project's records", async () => {
    const otherProjectId = "other-external-project";
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(projectRef(db, otherProjectId), { title: "別公演", memberUids: [ownerUid] });
      await setDoc(memberRef(db, ownerUid, otherProjectId), { uid: ownerUid, role: "owner" });
      await setDoc(externalPerformanceRef(db, "external-other", otherProjectId), externalPerformanceData(ownerUid));
    });
    await assertFails(getDoc(externalPerformanceRef(firestoreFor(viewerUid), "external-other", otherProjectId)));
  });

  it("requires the safe schema, server metadata, and exact revision increments", async () => {
    const db = firestoreFor(ownerUid);
    await assertFails(setDoc(externalPerformanceRef(db, "missing-name"), externalPerformanceData(ownerUid, { organizationName: "" })));
    const ref = externalPerformanceRef(db, "revision-check");
    await assertSucceeds(setDoc(ref, externalPerformanceData(ownerUid)));
    await assertFails(updateDoc(ref, { venue: "不正更新", revision: 2, updatedAt: serverTimestamp(), updatedByUid: ownerUid }));
    await assertFails(updateDoc(ref, { secretField: "保存不可", revision: 1, updatedAt: serverTimestamp(), updatedByUid: ownerUid }));
  });

  it("allows an undecided insertion quantity and validates a supplied quantity", async () => {
    const db = firestoreFor(ownerUid);
    const insertion = {
      method: "with_work", dateTimeText: "11/20 18時頃", postalAddress: "",
      postalRecipient: "", postalArrivalText: "", note: "", status: "contacted",
    };
    const ref = externalPerformanceRef(db, "optional-quantity");
    await assertSucceeds(setDoc(ref, externalPerformanceData(ownerUid, { insertion })));
    await assertSucceeds(updateDoc(ref, {
      insertion: { ...insertion, quantity: 300 }, revision: 1,
      updatedAt: serverTimestamp(), updatedByUid: ownerUid,
    }));
    await assertSucceeds(updateDoc(ref, {
      insertion, revision: 2, updatedAt: serverTimestamp(), updatedByUid: ownerUid,
    }));
    for (const quantity of [0, -1, 1.5, 1000001]) {
      await assertFails(setDoc(
        externalPerformanceRef(db, `bad-quantity-${String(quantity).replace(".", "-")}`),
        externalPerformanceData(ownerUid, { insertion: { ...insertion, quantity } }),
      ));
    }
  });

  it("accepts postal shipping fields for editors and rejects direct alteration of notification settings", async () => {
    const shipping = { arrivalDate: "2027-02-08", overrideDate: "2027-02-04", transitDays: 3, bufferDays: 1, shippedDate: "" };
    const insertion = { method: "postal", dateTimeText: "", postalAddress: "", postalRecipient: "",
      postalArrivalText: "午前指定", note: "", status: "cancelled", shipping };
    const db = firestoreFor(editorUid);
    await assertSucceeds(setDoc(externalPerformanceRef(db, "postal"), externalPerformanceData(editorUid, { insertion })));
    for (const invalid of [{ method: "with_work", postalAddress: "郵送先" }, { shipping: { ...shipping, overrideDate: "2027-02-09" } },
      { shipping: { ...shipping, bufferDays: -1 } }, { shipping: { ...shipping, extra: true } }]) {
      await assertFails(setDoc(externalPerformanceRef(db, "invalid-postal"), externalPerformanceData(editorUid, { insertion: { ...insertion, ...invalid } })));
    }
    for (const uid of [ownerUid, editorUid, viewerUid]) {
      const client = firestoreFor(uid);
      const ref = doc(client, "insertionShippingAlertSettings", projectId);
      await assertFails(getDoc(ref));
      await assertFails(setDoc(ref, { enabled: true, recipientUids: [uid] }));
      await assertFails(setDoc(doc(client, "lineNotificationDeliveries", "postal"), { status: "sent" }));
    }
  });

  it("validates automatic postal dates and preset fields while retaining dormant manual shipping", async () => {
    const db = firestoreFor(editorUid);
    const insertion = { method: "postal", insertionDate: "2027-03-07", dateTimeText: "", postalAddress: "", postalRecipient: "",
      postalArrivalText: "旧補足", note: "", status: "confirmed" };
    const shipping = { arrivalDate: "2027-03-07", overrideDate: "", transitDays: 3, bufferDays: 1, shippedDate: "",
      arrivalMode: "auto", arrivalWindow: "morning" };
    const ref = externalPerformanceRef(db, "arrival");
    await assertSucceeds(setDoc(ref, externalPerformanceData(editorUid, { insertion: { ...insertion, shipping } })));
    for (const invalid of [
      { arrivalDate: "2027-03-08" }, { arrivalMode: "automatic" }, { arrivalWindow: "night" },
      { arrivalWindow: "custom" }, { arrivalWindow: "custom", arrivalWindowText: "　　" }, { arrivalWindowText: "以前の指定" },
    ]) {
      await assertFails(setDoc(externalPerformanceRef(db, "invalid-arrival"), externalPerformanceData(editorUid, {
        insertion: { ...insertion, shipping: { ...shipping, ...invalid } },
      })));
    }
    const { insertionDate, ...oldClient } = insertion;
    const update = (value) => updateDoc(ref, { insertion: value, revision: 1, updatedAt: serverTimestamp(), updatedByUid: editorUid });
    await assertFails(update({ ...oldClient, shipping }));
    await assertSucceeds(update({ ...insertion, insertionDate, method: "without_work",
      shipping: { ...shipping, arrivalMode: "manual", arrivalWindow: "custom", arrivalWindowText: "15時まで" } }));
  });

  it("keeps CSV import serialization state server-only", async () => {
    for (const db of [firestoreFor(), firestoreFor(ownerUid), firestoreFor(editorUid), firestoreFor(viewerUid)]) {
      const ref = doc(db, "projects", projectId, "externalPerformanceImportState", "current");
      await assertFails(getDoc(ref));
      await assertFails(setDoc(ref, { revision: 1, updatedAt: serverTimestamp() }));
    }
  });

  it("rejects old-client writes that lose shipping or cancellation while allowing explicit current-client updates", async () => {
    const db = firestoreFor(editorUid);
    const shipping = { arrivalDate: "2027-02-08", overrideDate: "", transitDays: 3, bufferDays: 1, shippedDate: "" };
    const legacy = { method: "postal", dateTimeText: "", postalAddress: "", postalRecipient: "",
      postalArrivalText: "", note: "", status: "confirmed" };
    const ref = externalPerformanceRef(db, "mixed-client");
    await assertSucceeds(setDoc(ref, externalPerformanceData(editorUid, { insertion: { ...legacy, status: "cancelled", shipping } })));
    const update = (revision, fields) => updateDoc(ref, { ...fields, revision, updatedAt: serverTimestamp(), updatedByUid: editorUid });
    await assertFails(update(1, { insertion: { ...legacy, status: "cancelled" } }));
    await assertFails(update(1, { insertion: { ...legacy, shipping } }));
    await assertFails(update(1, { insertion: null }));
    await assertSucceeds(update(1, { note: "旧画面からの補足" }));
    await assertSucceeds(update(2, { insertion: { ...legacy, shipping }, insertionEditRevision: 2 }));
    await assertFails(update(3, { insertion: legacy }));
    await assertFails(update(3, { insertion: legacy, insertionEditRevision: 2 }));
    await assertSucceeds(update(3, { insertion: null, insertionEditRevision: 3 }));
  });
});

describe("multiple flyers", () => {
  it("allows owners and editors to write and viewers to read only", async () => {
    for (const uid of [ownerUid, editorUid]) {
      const db = firestoreFor(uid);
      const ref = flyerRef(db, `flyer-${uid}`);
      await assertSucceeds(setDoc(ref, flyerData(uid)));
      await assertSucceeds(updateDoc(ref, { name: `更新-${uid}`, revision: 1, updatedAt: serverTimestamp(), updatedByUid: uid }));
      await assertSucceeds(deleteDoc(ref));
    }
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(flyerRef(context.firestore()), { ...flyerData(ownerUid), createdAt: new Date(), updatedAt: new Date() });
    });
    const viewerDb = firestoreFor(viewerUid);
    await assertSucceeds(getDoc(flyerRef(viewerDb)));
    await assertSucceeds(getDocs(collection(viewerDb, "projects", projectId, "flyers")));
    await assertFails(setDoc(flyerRef(viewerDb, "viewer-create"), flyerData(viewerUid)));
    await assertFails(updateDoc(flyerRef(viewerDb), { name: "変更不可" }));
    await assertFails(deleteDoc(flyerRef(viewerDb)));
    await assertFails(getDoc(flyerRef(firestoreFor(outsiderUid))));
  });

  it("enforces allowlist, numeric limits, dates, metadata, and exact revisions", async () => {
    const db = firestoreFor(ownerUid);
    await assertSucceeds(setDoc(flyerRef(db, "minimal"), {
      name: "最小チラシ", enabled: false, revision: 0,
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
      createdByUid: ownerUid, updatedByUid: ownerUid,
    }));
    for (const [id, overrides] of [
      ["empty-name", { name: "" }],
      ["extra-field", { secret: "no" }],
      ["bad-quantity-zero", { quantity: 0 }],
      ["bad-quantity-decimal", { quantity: 1.5 }],
      ["bad-cost", { printCost: -1 }],
      ["bad-order", { order: 0 }],
      ["bad-date", { submissionDate: "2026/11/01" }],
      ["bad-revision", { revision: 1 }],
      ["spoofed-user", { createdByUid: editorUid }],
    ]) {
      await assertFails(setDoc(flyerRef(db, id), flyerData(ownerUid, overrides)));
    }
    const ref = flyerRef(db, "revision-check");
    await assertSucceeds(setDoc(ref, flyerData(ownerUid)));
    await assertFails(updateDoc(ref, { name: "飛び越し", revision: 2, updatedAt: serverTimestamp(), updatedByUid: ownerUid }));
    await assertFails(updateDoc(ref, { createdByUid: editorUid, revision: 1, updatedAt: serverTimestamp(), updatedByUid: ownerUid }));
  });

  it("accepts optional flyer distribution fields only for valid types and allowed channel keys", async () => {
    const db = firestoreFor(editorUid);
    const ref = flyerRef(db, "distribution");
    await assertSucceeds(setDoc(ref, flyerData(editorUid, {
      distributionPlannedDate: "2027-01-01",
      distributionStartedDate: "2027-01-02",
      distributionChannels: { venue: true, facilities: false, inserts: true, dm: true, performers: false, other: "詳細" },
      distributionNote: "試験用備考",
    })));
    const update = { distributionStartedDate: "2027-01-03", revision: 1, updatedAt: serverTimestamp() };
    await assertFails(updateDoc(flyerRef(firestoreFor(viewerUid), "distribution"), { ...update, updatedByUid: viewerUid }));
    await assertFails(getDoc(flyerRef(firestoreFor(outsiderUid), "distribution")));
    for (const [index, invalid] of [
      { distributionPlannedDate: "2027/01/01" }, { distributionStartedDate: false },
      { distributionChannels: [] }, { distributionChannels: { unknown: true } },
      { distributionChannels: { inserts: "yes" } }, { distributionChannels: { other: "a".repeat(201) } },
      { distributionNote: null }, { distributionNote: "a".repeat(2001) },
    ].entries()) {
      await assertFails(setDoc(flyerRef(db, `invalid-distribution-${index}`), flyerData(editorUid, invalid)));
    }
  });
});

describe("production asset flyer relations", () => {
  it("keeps flyerIds optional and accepts lists up to 50 entries", async () => {
    const db = firestoreFor(ownerUid);
    await assertSucceeds(setDoc(productionAssetRef(db, "without-relations"), productionAssetData(ownerUid)));
    await assertSucceeds(setDoc(productionAssetRef(db, "with-relations"), productionAssetData(ownerUid, {
      flyerIds: ["legacy-production-flyer", "flyer-a"],
    })));
    await assertSucceeds(setDoc(productionAssetRef(db, "max-relations"), productionAssetData(ownerUid, {
      flyerIds: Array.from({ length: 50 }, (_, index) => `flyer-${index}`),
    })));
    await assertFails(setDoc(productionAssetRef(db, "too-many-relations"), productionAssetData(ownerUid, {
      flyerIds: Array.from({ length: 51 }, (_, index) => `flyer-${index}`),
    })));
    await assertFails(setDoc(productionAssetRef(db, "not-a-list"), productionAssetData(ownerUid, {
      flyerIds: "flyer-a",
    })));
  });

  it("allows owner and editor writes, viewer reads, and rejects viewer writes", async () => {
    const ownerDb = firestoreFor(ownerUid);
    const editorDb = firestoreFor(editorUid);
    const viewerDb = firestoreFor(viewerUid);
    await assertSucceeds(setDoc(productionAssetRef(ownerDb, "owner-asset"), productionAssetData(ownerUid, { flyerIds: ["flyer-a"] })));
    await assertSucceeds(setDoc(productionAssetRef(editorDb, "editor-asset"), productionAssetData(editorUid, { flyerIds: ["flyer-a"] })));
    await assertSucceeds(getDoc(productionAssetRef(viewerDb, "owner-asset")));
    await assertFails(updateDoc(productionAssetRef(viewerDb, "owner-asset"), {
      flyerIds: [], revision: 1, updatedAt: serverTimestamp(), updatedByUid: viewerUid,
    }));
  });
});

describe("rehearsals", () => {
  it("allows owners and editors to read, create, update, and delete", async () => {
    for (const [uid, id] of [[ownerUid, "owner-rehearsal"], [editorUid, "editor-rehearsal"]]) {
      const db = firestoreFor(uid);
      const ref = rehearsalRef(db, id);
      await assertSucceeds(setDoc(ref, rehearsalData(uid)));
      await assertSucceeds(getDoc(ref));
      await assertSucceeds(updateDoc(ref, { venue: "和室", revision: 1, updatedAt: serverTimestamp(), updatedByUid: uid }));
      await assertSucceeds(deleteDoc(ref));
    }
  });

  it("allows viewers to read but denies all writes", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(rehearsalRef(context.firestore()), { ...rehearsalData(ownerUid), createdAt: new Date(), updatedAt: new Date() });
    });
    const db = firestoreFor(viewerUid);
    await assertSucceeds(getDoc(rehearsalRef(db)));
    await assertSucceeds(getDocs(collection(db, "projects", projectId, "rehearsals")));
    await assertFails(setDoc(rehearsalRef(db, "viewer-create"), rehearsalData(viewerUid)));
    await assertFails(updateDoc(rehearsalRef(db), { venue: "改ざん", revision: 1, updatedAt: serverTimestamp(), updatedByUid: viewerUid }));
    await assertFails(deleteDoc(rehearsalRef(db)));
  });

  it("denies every operation to non-members", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(rehearsalRef(context.firestore()), { ...rehearsalData(ownerUid), createdAt: new Date(), updatedAt: new Date() });
    });
    const db = firestoreFor(outsiderUid);
    await assertFails(getDoc(rehearsalRef(db)));
    await assertFails(getDocs(collection(db, "projects", projectId, "rehearsals")));
    await assertFails(setDoc(rehearsalRef(db, "outsider-create"), rehearsalData(outsiderUid)));
    await assertFails(updateDoc(rehearsalRef(db), { venue: "改ざん", revision: 1, updatedAt: serverTimestamp(), updatedByUid: outsiderUid }));
    await assertFails(deleteDoc(rehearsalRef(db)));
  });

  it("rejects invalid types and custom type combinations", async () => {
    const db = firestoreFor(ownerUid);
    await assertFails(setDoc(rehearsalRef(db, "invalid-type"), rehearsalData(ownerUid, { type: "dance" })));
    await assertFails(setDoc(rehearsalRef(db, "removed-reading"), rehearsalData(ownerUid, { type: "reading" })));
    await assertFails(setDoc(rehearsalRef(db, "removed-run-through"), rehearsalData(ownerUid, { type: "run_through" })));
    await assertFails(setDoc(rehearsalRef(db, "other-empty"), rehearsalData(ownerUid, { type: "other", customType: "" })));
    await assertFails(setDoc(rehearsalRef(db, "acting-custom"), rehearsalData(ownerUid, { type: "acting", customType: "自主稽古" })));
    await assertSucceeds(setDoc(rehearsalRef(db, "meeting-valid"), rehearsalData(ownerUid, { type: "meeting" })));
    await assertSucceeds(setDoc(rehearsalRef(db, "other-valid"), rehearsalData(ownerUid, { type: "other", customType: "自主稽古" })));
  });

  it("rejects endAt at or before startAt and oversized text", async () => {
    const db = firestoreFor(editorUid);
    await assertFails(setDoc(rehearsalRef(db, "equal-time"), rehearsalData(editorUid, { endAt: new Date("2026-11-15T04:00:00Z") })));
    await assertFails(setDoc(rehearsalRef(db, "before-time"), rehearsalData(editorUid, { endAt: new Date("2026-11-15T03:59:00Z") })));
    await assertFails(setDoc(rehearsalRef(db, "long-venue"), rehearsalData(editorUid, { venue: "a".repeat(201) })));
  });

  it("rejects revision skipping, UID impersonation, and non-server timestamps", async () => {
    const db = firestoreFor(editorUid);
    await assertFails(setDoc(rehearsalRef(db, "bad-revision"), rehearsalData(editorUid, { revision: 1 })));
    await assertFails(setDoc(rehearsalRef(db, "uid-spoof"), rehearsalData(ownerUid)));
    await assertFails(setDoc(rehearsalRef(db, "bad-created-time"), rehearsalData(editorUid, { createdAt: new Date(0) })));
    await assertFails(setDoc(rehearsalRef(db, "bad-updated-time"), rehearsalData(editorUid, { updatedAt: new Date(0) })));
  });

  it("rejects revision jumps, creator metadata changes, and extra fields on update", async () => {
    const db = firestoreFor(ownerUid);
    const ref = rehearsalRef(db, "protected-update");
    await assertSucceeds(setDoc(ref, rehearsalData(ownerUid)));
    await assertFails(updateDoc(ref, { revision: 2, updatedAt: serverTimestamp(), updatedByUid: ownerUid }));
    await assertFails(updateDoc(ref, { revision: 1, createdByUid: editorUid, updatedAt: serverTimestamp(), updatedByUid: ownerUid }));
    await assertFails(updateDoc(ref, { revision: 1, createdAt: serverTimestamp(), updatedAt: serverTimestamp(), updatedByUid: ownerUid }));
    await assertFails(updateDoc(ref, { revision: 1, unexpected: true, updatedAt: serverTimestamp(), updatedByUid: ownerUid }));
  });

  it("rejects fields outside the rehearsal schema on create", async () => {
    await assertFails(setDoc(rehearsalRef(firestoreFor(ownerUid), "extra-field"), rehearsalData(ownerUid, { date: "2026-11-15" })));
  });

  it("keeps legacy removed types readable and allows an editor to convert them to acting", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(rehearsalRef(context.firestore(), "legacy-reading"), {
        ...rehearsalData(ownerUid, { type: "reading" }),
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    });
    const db = firestoreFor(editorUid);
    await assertSucceeds(getDoc(rehearsalRef(db, "legacy-reading")));
    await assertSucceeds(updateDoc(rehearsalRef(db, "legacy-reading"), {
      type: "acting",
      revision: 1,
      updatedAt: serverTimestamp(),
      updatedByUid: editorUid,
    }));
  });
});

describe("participants", () => {
  it("allows owners and editors to create and update participants", async () => {
    const ownerDb = firestoreFor(ownerUid);
    const editorDb = firestoreFor(editorUid);
    await assertSucceeds(setDoc(participantRef(ownerDb, "owner-created"), participantData(ownerUid)));
    await assertSucceeds(setDoc(participantRef(editorDb, "editor-created"), participantData(editorUid, { specialPractice: "stage_combat" })));
    await assertSucceeds(updateDoc(participantRef(editorDb, "owner-created"), {
      displayName: "更新参加者",
      active: false,
      updatedAt: serverTimestamp(),
      updatedByUid: editorUid,
    }));
    const updated = await getDoc(participantRef(ownerDb, "owner-created"));
    strictEqual(updated.data()?.active, false);
  });

  it("allows viewers to read participants but denies their writes", async () => {
    await assertSucceeds(setDoc(participantRef(firestoreFor(ownerUid)), participantData(ownerUid)));
    const viewerDb = firestoreFor(viewerUid);
    await assertSucceeds(getDocs(collection(viewerDb, "projects", projectId, "participants")));
    await assertFails(setDoc(participantRef(viewerDb, "viewer-created"), participantData(viewerUid)));
    await assertFails(updateDoc(participantRef(viewerDb), {
      active: false,
      updatedAt: serverTimestamp(),
      updatedByUid: viewerUid,
    }));
    await assertFails(deleteDoc(participantRef(viewerDb)));
  });

  it("denies non-member reads and writes", async () => {
    const db = firestoreFor(outsiderUid);
    await assertFails(getDocs(collection(db, "projects", projectId, "participants")));
    await assertFails(setDoc(participantRef(db), participantData(outsiderUid)));
  });

  it("validates display name, special practice, linked UID, active, and schema", async () => {
    const db = firestoreFor(ownerUid);
    await assertFails(setDoc(participantRef(db, "empty-name"), participantData(ownerUid, { displayName: "" })));
    await assertFails(setDoc(participantRef(db, "bad-special"), participantData(ownerUid, { specialPractice: "acting" })));
    await assertFails(setDoc(participantRef(db, "bad-active"), participantData(ownerUid, { active: "yes" })));
    await assertFails(setDoc(participantRef(db, "bad-linked"), participantData(ownerUid, { linkedUserUid: 42 })));
    await assertFails(setDoc(participantRef(db, "extra-field"), participantData(ownerUid, { privateNote: "不可" })));
    await assertSucceeds(setDoc(participantRef(db, "null-linked"), participantData(ownerUid, { linkedUserUid: null, active: false })));
    await assertSucceeds(setDoc(participantRef(db, "dance"), participantData(ownerUid, { specialPractice: "japanese_dance" })));
    await assertSucceeds(setDoc(participantRef(db, "acting-combat"), participantData(ownerUid, {
      rehearsalParticipationTypes: ["acting", "stage_combat"],
    })));
    await assertSucceeds(setDoc(participantRef(db, "dance-only"), participantData(ownerUid, {
      rehearsalParticipationTypes: ["japanese_dance"],
    })));
    await assertFails(setDoc(participantRef(db, "bad-rehearsal-type"), participantData(ownerUid, {
      rehearsalParticipationTypes: ["meeting"],
    })));
    await assertFails(setDoc(participantRef(db, "duplicate-rehearsal-type"), participantData(ownerUid, {
      rehearsalParticipationTypes: ["acting", "acting"],
    })));
  });

  it("requires a matching internal link and prevents duplicate linked users", async () => {
    const db = firestoreFor(ownerUid);
    await assertFails(setDoc(participantRef(db, "missing-link"), participantData(ownerUid, { linkedUserUid: editorUid })));
    await assertSucceeds(createLinkedParticipant(db, ownerUid, "linked-first", editorUid));

    const duplicate = writeBatch(db);
    duplicate.set(participantRef(db, "linked-second"), participantData(ownerUid, { linkedUserUid: editorUid }));
    duplicate.set(participantLinkedUserRef(db, editorUid), { participantId: "linked-second" });
    await assertFails(duplicate.commit());
  });

  it("accepts null or a current project member UID and rejects a non-member UID", async () => {
    const db = firestoreFor(ownerUid);
    await assertSucceeds(setDoc(participantRef(db, "unlinked"), participantData(ownerUid, { linkedUserUid: null })));
    await assertSucceeds(createLinkedParticipant(db, ownerUid, "linked-member", editorUid));

    const nonMember = writeBatch(db);
    nonMember.set(participantRef(db, "linked-outsider"), participantData(ownerUid, { linkedUserUid: outsiderUid }));
    nonMember.set(participantLinkedUserRef(db, outsiderUid), { participantId: "linked-outsider" });
    await assertFails(nonMember.commit());
  });

  it("allows an editor to change or clear a linked user atomically", async () => {
    const ownerDb = firestoreFor(ownerUid);
    await assertSucceeds(createLinkedParticipant(ownerDb, ownerUid, "linked", editorUid));
    const editorDb = firestoreFor(editorUid);
    const change = writeBatch(editorDb);
    change.update(participantRef(editorDb, "linked"), {
      linkedUserUid: viewerUid,
      updatedAt: serverTimestamp(),
      updatedByUid: editorUid,
    });
    change.delete(participantLinkedUserRef(editorDb, editorUid));
    change.set(participantLinkedUserRef(editorDb, viewerUid), { participantId: "linked" });
    await assertSucceeds(change.commit());

    const nonMemberChange = writeBatch(editorDb);
    nonMemberChange.update(participantRef(editorDb, "linked"), {
      linkedUserUid: outsiderUid,
      updatedAt: serverTimestamp(),
      updatedByUid: editorUid,
    });
    nonMemberChange.delete(participantLinkedUserRef(editorDb, viewerUid));
    nonMemberChange.set(participantLinkedUserRef(editorDb, outsiderUid), { participantId: "linked" });
    await assertFails(nonMemberChange.commit());

    const clear = writeBatch(editorDb);
    clear.update(participantRef(editorDb, "linked"), {
      linkedUserUid: null,
      updatedAt: serverTimestamp(),
      updatedByUid: editorUid,
    });
    clear.delete(participantLinkedUserRef(editorDb, viewerUid));
    await assertSucceeds(clear.commit());
  });

  it("protects creator metadata and disallows document deletion", async () => {
    const db = firestoreFor(ownerUid);
    await assertSucceeds(setDoc(participantRef(db), participantData(ownerUid)));
    await assertFails(updateDoc(participantRef(db), {
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedByUid: ownerUid,
    }));
    await assertFails(updateDoc(participantRef(db), {
      createdByUid: editorUid,
      updatedAt: serverTimestamp(),
      updatedByUid: ownerUid,
    }));
    await assertFails(deleteDoc(participantRef(db)));
  });
});

describe("people", () => {
  it("allows members to read and owners or editors to create and update", async () => {
    const ownerDb = firestoreFor(ownerUid);
    const editorDb = firestoreFor(editorUid);
    await assertSucceeds(setDoc(personRef(ownerDb, "owner-person"), personData(ownerUid)));
    await assertSucceeds(setDoc(personRef(editorDb, "editor-person"), personData(editorUid, {
      attendanceTarget: false,
      specialPractice: "stage_combat",
    })));
    await assertSucceeds(updateDoc(personRef(editorDb, "owner-person"), {
      attendanceTarget: false,
      publicNote: "更新",
      updatedAt: serverTimestamp(),
      updatedByUid: editorUid,
    }));
    await assertSucceeds(getDocs(collection(firestoreFor(viewerUid), "projects", projectId, "people")));
  });

  it("keeps viewers read-only and denies nonmembers", async () => {
    const ownerDb = firestoreFor(ownerUid);
    await assertSucceeds(setDoc(personRef(ownerDb), personData(ownerUid)));
    const viewerDb = firestoreFor(viewerUid);
    await assertFails(setDoc(personRef(viewerDb, "viewer-person"), personData(viewerUid)));
    await assertFails(updateDoc(personRef(viewerDb), {
      active: false,
      updatedAt: serverTimestamp(),
      updatedByUid: viewerUid,
    }));
    await assertFails(deleteDoc(personRef(viewerDb)));
    const outsiderDb = firestoreFor(outsiderUid);
    await assertFails(getDocs(collection(outsiderDb, "projects", projectId, "people")));
    await assertFails(setDoc(personRef(outsiderDb, "outsider-person"), personData(outsiderUid)));
  });

  it("validates schema, special practice, attendance target, and linked project members", async () => {
    const db = firestoreFor(ownerUid);
    await assertFails(setDoc(personRef(db, "empty-name"), personData(ownerUid, { displayName: "" })));
    await assertFails(setDoc(personRef(db, "bad-target"), personData(ownerUid, { attendanceTarget: "yes" })));
    await assertFails(setDoc(personRef(db, "bad-special"), personData(ownerUid, { specialPractice: "acting" })));
    await assertFails(setDoc(personRef(db, "bad-link"), personData(ownerUid, { linkedUserUid: outsiderUid })));
    await assertFails(setDoc(personRef(db, "extra"), personData(ownerUid, { privateNote: "不可" })));
    await assertSucceeds(setDoc(personRef(db, "linked"), personData(ownerUid, { linkedUserUid: editorUid })));
    await assertSucceeds(setDoc(personRef(db, "all-rehearsals"), personData(ownerUid, {
      rehearsalParticipationTypes: ["acting", "japanese_dance", "stage_combat"],
    })));
    await assertFails(setDoc(personRef(db, "bad-rehearsal-type"), personData(ownerUid, {
      rehearsalParticipationTypes: ["other"],
    })));
  });

  it("protects creator metadata and prohibits deletion", async () => {
    const db = firestoreFor(ownerUid);
    await assertSucceeds(setDoc(personRef(db), personData(ownerUid)));
    await assertFails(updateDoc(personRef(db), {
      createdByUid: editorUid,
      updatedAt: serverTimestamp(),
      updatedByUid: ownerUid,
    }));
    await assertFails(updateDoc(personRef(db), {
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedByUid: ownerUid,
    }));
    await assertFails(deleteDoc(personRef(db)));
  });

  it("allows an owner to preserve participant metadata during same-ID migration", async () => {
    const db = firestoreFor(ownerUid);
    const createdAt = new Date("2026-01-01T00:00:00Z");
    const updatedAt = new Date("2026-02-01T00:00:00Z");
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(participantRef(context.firestore(), "migration-person"), {
        ...participantData(editorUid, {
          displayName: "移行対象",
          specialPractice: "japanese_dance",
          linkedUserUid: viewerUid,
          active: false,
        }),
        createdAt,
        updatedAt,
        createdByUid: editorUid,
        updatedByUid: ownerUid,
      });
    });
    await assertSucceeds(setDoc(personRef(db, "migration-person"), {
      displayName: "移行対象",
      attendanceTarget: false,
      specialPractice: "japanese_dance",
      linkedUserUid: viewerUid,
      publicNote: "公開備考",
      active: false,
      createdAt,
      updatedAt,
      createdByUid: editorUid,
      updatedByUid: ownerUid,
    }));
    await assertFails(setDoc(personRef(db, "wrong-migration"), {
      ...personData(ownerUid),
      createdAt,
      updatedAt,
      createdByUid: editorUid,
      updatedByUid: ownerUid,
    }));
  });
});

describe("attendance records", () => {
  it("allows owners and editors to create and update records for an existing participant", async () => {
    const ownerDb = firestoreFor(ownerUid);
    await createAttendanceParticipant(ownerDb);
    await assertSucceeds(setDoc(attendanceRef(ownerDb), attendanceData(ownerUid)));

    const editorDb = firestoreFor(editorUid);
    await assertSucceeds(updateDoc(attendanceRef(editorDb), {
      status: "tentative",
      availableFrom: null,
      availableUntil: null,
      publicNote: "確認中",
      updatedAt: serverTimestamp(),
      updatedByUid: editorUid,
    }));
  });

  it("allows viewer reads but denies viewer creates and updates", async () => {
    const ownerDb = firestoreFor(ownerUid);
    await createAttendanceParticipant(ownerDb);
    await assertSucceeds(setDoc(attendanceRef(ownerDb), attendanceData(ownerUid)));
    const viewerDb = firestoreFor(viewerUid);
    await assertSucceeds(getDocs(collection(viewerDb, "projects", projectId, "attendanceRecords")));
    await assertFails(setDoc(attendanceRef(viewerDb, "2026-11-04"), attendanceData(viewerUid, { date: "2026-11-04" })));
    await assertFails(updateDoc(attendanceRef(viewerDb), {
      publicNote: "改ざん",
      updatedAt: serverTimestamp(),
      updatedByUid: viewerUid,
    }));
  });

  it("denies non-member reads and writes", async () => {
    const ownerDb = firestoreFor(ownerUid);
    await createAttendanceParticipant(ownerDb);
    await assertSucceeds(setDoc(attendanceRef(ownerDb), attendanceData(ownerUid)));
    const outsiderDb = firestoreFor(outsiderUid);
    await assertFails(getDocs(collection(outsiderDb, "projects", projectId, "attendanceRecords")));
    await assertFails(setDoc(attendanceRef(outsiderDb, "2026-11-04"), attendanceData(outsiderUid, { date: "2026-11-04" })));
  });

  it("requires an existing participant and a deterministic document ID", async () => {
    const db = firestoreFor(ownerUid);
    await assertFails(setDoc(attendanceRef(db), attendanceData(ownerUid)));
    await createAttendanceParticipant(db);
    await assertFails(setDoc(doc(db, "projects", projectId, "attendanceRecords", "random-id"), attendanceData(ownerUid)));
    await assertSucceeds(setDoc(attendanceRef(db), attendanceData(ownerUid)));
  });

  it("validates status, dates, times, notes, and the exact schema", async () => {
    const db = firestoreFor(ownerUid);
    await createAttendanceParticipant(db);
    await assertFails(setDoc(attendanceRef(db), attendanceData(ownerUid, { status: "unanswered" })));
    await assertFails(setDoc(attendanceRef(db, "2026-13-03"), attendanceData(ownerUid, { date: "2026-13-03" })));
    await assertFails(setDoc(attendanceRef(db), attendanceData(ownerUid, { availableFrom: "9:00" })));
    await assertFails(setDoc(attendanceRef(db), attendanceData(ownerUid, { availableFrom: "16:30", availableUntil: "16:30" })));
    await assertFails(setDoc(attendanceRef(db), attendanceData(ownerUid, { status: "absent" })));
    await assertFails(setDoc(attendanceRef(db), attendanceData(ownerUid, { status: "tentative", availableFrom: null })));
    await assertFails(setDoc(attendanceRef(db), attendanceData(ownerUid, { publicNote: "a".repeat(2001) })));
    await assertFails(setDoc(attendanceRef(db), attendanceData(ownerUid, { privateNote: "不可" })));
    await assertSucceeds(setDoc(attendanceRef(db), attendanceData(ownerUid)));
  });

  it("accepts null times for absent and tentative", async () => {
    const db = firestoreFor(ownerUid);
    await createAttendanceParticipant(db);
    await assertSucceeds(setDoc(attendanceRef(db), attendanceData(ownerUid, {
      status: "absent", availableFrom: null, availableUntil: null,
    })));
    await assertSucceeds(setDoc(attendanceRef(db, "2026-11-04"), attendanceData(ownerUid, {
      date: "2026-11-04", status: "tentative", availableFrom: null, availableUntil: null,
    })));
  });

  it("protects creator metadata and immutable participant and date fields", async () => {
    const db = firestoreFor(ownerUid);
    await createAttendanceParticipant(db);
    await setDoc(participantRef(db, "participant-b"), participantData(ownerUid));
    await assertSucceeds(setDoc(attendanceRef(db), attendanceData(ownerUid)));
    await assertFails(updateDoc(attendanceRef(db), {
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(), updatedByUid: ownerUid,
    }));
    await assertFails(updateDoc(attendanceRef(db), {
      createdByUid: editorUid, updatedAt: serverTimestamp(), updatedByUid: ownerUid,
    }));
    await assertFails(updateDoc(attendanceRef(db), {
      participantId: "participant-b", updatedAt: serverTimestamp(), updatedByUid: ownerUid,
    }));
    await assertFails(updateDoc(attendanceRef(db), {
      date: "2026-11-04", updatedAt: serverTimestamp(), updatedByUid: ownerUid,
    }));
  });

  it("allows owner and editor to cancel attendance and denies unrelated accounts", async () => {
    const ownerDb = firestoreFor(ownerUid);
    await createAttendanceParticipant(ownerDb);
    await assertSucceeds(setDoc(attendanceRef(ownerDb), attendanceData(ownerUid)));
    await assertFails(deleteDoc(attendanceRef(firestoreFor(viewerUid))));
    await assertFails(deleteDoc(attendanceRef(firestoreFor(outsiderUid))));
    await assertSucceeds(deleteDoc(attendanceRef(firestoreFor(editorUid))));
    await assertSucceeds(setDoc(attendanceRef(ownerDb), attendanceData(ownerUid)));
    await assertSucceeds(deleteDoc(attendanceRef(ownerDb)));
  });

  it("allows a viewer to create and update only their linked active participant attendance", async () => {
    const ownerDb = firestoreFor(ownerUid);
    await assertSucceeds(createLinkedParticipant(ownerDb, ownerUid, "viewer-participant", viewerUid));
    const viewerDb = firestoreFor(viewerUid);
    const date = tokyoDateAfter(11);
    const selfRef = attendanceRef(viewerDb, date, "viewer-participant");
    await assertSucceeds(setDoc(selfRef, attendanceData(viewerUid, { participantId: "viewer-participant", date })));
    await assertSucceeds(updateDoc(selfRef, {
      status: "tentative",
      availableFrom: null,
      availableUntil: null,
      publicNote: "確認中",
      updatedAt: serverTimestamp(),
      updatedByUid: viewerUid,
    }));
    await assertSucceeds(deleteDoc(selfRef));
  });

  it("locks viewer creates, updates and cancellations from ten days before", async () => {
    const ownerDb = firestoreFor(ownerUid);
    await assertSucceeds(createLinkedParticipant(ownerDb, ownerUid, "viewer-participant", viewerUid));
    const viewerDb = firestoreFor(viewerUid);
    const lockedDate = tokyoDateAfter(10);
    const lockedRef = attendanceRef(viewerDb, lockedDate, "viewer-participant");

    await assertFails(setDoc(lockedRef, attendanceData(viewerUid, {
      participantId: "viewer-participant",
      date: lockedDate,
    })));
    await assertSucceeds(setDoc(attendanceRef(ownerDb, lockedDate, "viewer-participant"), attendanceData(ownerUid, {
      participantId: "viewer-participant",
      date: lockedDate,
    })));
    await assertFails(deleteDoc(lockedRef));
    await assertFails(updateDoc(lockedRef, {
      publicNote: "期限後の本人更新",
      updatedAt: serverTimestamp(),
      updatedByUid: viewerUid,
    }));
    await assertSucceeds(updateDoc(attendanceRef(ownerDb, lockedDate, "viewer-participant"), {
      publicNote: "Owner更新",
      updatedAt: serverTimestamp(),
      updatedByUid: ownerUid,
    }));
    await assertSucceeds(updateDoc(attendanceRef(firestoreFor(editorUid), lockedDate, "viewer-participant"), {
      publicNote: "Editor更新",
      updatedAt: serverTimestamp(),
      updatedByUid: editorUid,
    }));
  });

  it("denies a viewer from creating or updating another participant attendance", async () => {
    const ownerDb = firestoreFor(ownerUid);
    await assertSucceeds(createLinkedParticipant(ownerDb, ownerUid, "viewer-participant", viewerUid));
    await assertSucceeds(setDoc(participantRef(ownerDb, "other-participant"), participantData(ownerUid)));
    await assertSucceeds(setDoc(attendanceRef(ownerDb, "2026-11-03", "other-participant"), attendanceData(ownerUid, { participantId: "other-participant" })));
    const viewerDb = firestoreFor(viewerUid);
    await assertFails(setDoc(attendanceRef(viewerDb, "2026-11-04", "other-participant"), attendanceData(viewerUid, {
      participantId: "other-participant", date: "2026-11-04",
    })));
    await assertFails(updateDoc(attendanceRef(viewerDb, "2026-11-03", "other-participant"), {
      publicNote: "改ざん",
      updatedAt: serverTimestamp(),
      updatedByUid: viewerUid,
    }));
  });

  it("denies self writes when the viewer is unlinked or the participant is inactive", async () => {
    const ownerDb = firestoreFor(ownerUid);
    await assertSucceeds(setDoc(participantRef(ownerDb, "unlinked"), participantData(ownerUid)));
    const viewerDb = firestoreFor(viewerUid);
    await assertFails(setDoc(attendanceRef(viewerDb, "2026-11-03", "unlinked"), attendanceData(viewerUid, { participantId: "unlinked" })));

    const inactive = writeBatch(ownerDb);
    inactive.set(participantRef(ownerDb, "inactive"), participantData(ownerUid, { linkedUserUid: viewerUid, active: false }));
    inactive.set(participantLinkedUserRef(ownerDb, viewerUid), { participantId: "inactive" });
    await assertSucceeds(inactive.commit());
    await assertFails(setDoc(attendanceRef(viewerDb, "2026-11-03", "inactive"), attendanceData(viewerUid, { participantId: "inactive" })));
  });

  it("denies viewer participant and audit UID impersonation", async () => {
    const ownerDb = firestoreFor(ownerUid);
    await assertSucceeds(createLinkedParticipant(ownerDb, ownerUid, "viewer-participant", viewerUid));
    await assertSucceeds(setDoc(participantRef(ownerDb, "other-participant"), participantData(ownerUid)));
    const viewerDb = firestoreFor(viewerUid);
    await assertFails(setDoc(attendanceRef(viewerDb, "2026-11-03", "viewer-participant"), attendanceData(viewerUid, {
      participantId: "other-participant",
    })));
    await assertFails(setDoc(attendanceRef(viewerDb, "2026-11-03", "viewer-participant"), attendanceData(ownerUid, {
      participantId: "viewer-participant",
      updatedByUid: viewerUid,
    })));
    await assertFails(setDoc(attendanceRef(viewerDb, "2026-11-03", "viewer-participant"), attendanceData(viewerUid, {
      participantId: "viewer-participant",
      updatedByUid: ownerUid,
    })));
  });

  it("revokes viewer self-write access after the participant link changes", async () => {
    const ownerDb = firestoreFor(ownerUid);
    await assertSucceeds(createLinkedParticipant(ownerDb, ownerUid, "viewer-participant", viewerUid));
    const viewerDb = firestoreFor(viewerUid);
    const date = tokyoDateAfter(11);
    const selfRef = attendanceRef(viewerDb, date, "viewer-participant");
    await assertSucceeds(setDoc(selfRef, attendanceData(viewerUid, { participantId: "viewer-participant", date })));

    const relink = writeBatch(ownerDb);
    relink.update(participantRef(ownerDb, "viewer-participant"), {
      linkedUserUid: editorUid,
      updatedAt: serverTimestamp(),
      updatedByUid: ownerUid,
    });
    relink.delete(participantLinkedUserRef(ownerDb, viewerUid));
    relink.set(participantLinkedUserRef(ownerDb, editorUid), { participantId: "viewer-participant" });
    await assertSucceeds(relink.commit());
    await assertFails(updateDoc(selfRef, {
      publicNote: "旧ユーザー更新",
      updatedAt: serverTimestamp(),
      updatedByUid: viewerUid,
    }));
  });
});

describe("activity logs", () => {
  it("allows owners and editors to create a log for themselves", async () => {
    await assertSucceeds(setDoc(activityRef(firestoreFor(ownerUid), "owner-log"), activityData(ownerUid)));
    await assertSucceeds(setDoc(activityRef(firestoreFor(editorUid), "editor-log"), activityData(editorUid)));
    await assertSucceeds(setDoc(activityRef(firestoreFor(ownerUid), "create-log"), activityData(ownerUid, "create")));
    await assertSucceeds(setDoc(activityRef(firestoreFor(editorUid), "delete-log"), activityData(editorUid, "delete")));
  });

  it("denies viewers from creating a log", async () => {
    await assertFails(setDoc(activityRef(firestoreFor(viewerUid)), activityData(viewerUid)));
  });

  it("allows members to read logs", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(activityRef(context.firestore()), {
        ...activityData(ownerUid),
        createdAt: new Date(),
      });
    });
    await assertSucceeds(getDoc(activityRef(firestoreFor(ownerUid))));
    await assertSucceeds(getDocs(collection(firestoreFor(viewerUid), "projects", projectId, "activityLogs")));
  });

  it("denies non-members from reading logs", async () => {
    await assertFails(getDocs(collection(firestoreFor(outsiderUid), "projects", projectId, "activityLogs")));
  });

  it("denies updates and deletes even by owners", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(activityRef(context.firestore()), {
        ...activityData(ownerUid),
        createdAt: new Date(),
      });
    });
    const ref = activityRef(firestoreFor(ownerUid));
    await assertFails(updateDoc(ref, { sectionLabel: "改ざん" }));
    await assertFails(deleteDoc(ref));
  });

  it("denies actorUid impersonation", async () => {
    await assertFails(setDoc(activityRef(firestoreFor(editorUid)), activityData(ownerUid)));
  });
});

describe("custom task related views", () => {
  it("allows owners and editors to save only defined internal view ids", async () => {
    await assertSucceeds(setDoc(taskRef(firestoreFor(ownerUid), "owner-related"), customTaskData(ownerUid, {
      relatedView: "external-performances",
    })));
    await assertSucceeds(setDoc(taskRef(firestoreFor(editorUid), "editor-related"), customTaskData(editorUid, {
      relatedView: "production-flyer",
    })));
    await assertFails(setDoc(taskRef(firestoreFor(viewerUid), "viewer-related"), customTaskData(viewerUid, {
      relatedView: "rehearsals",
    })));
    for (const [id, relatedView] of [
      ["external-url", "https://example.com"],
      ["javascript-url", "javascript:alert(1)"],
      ["project-path", `/projects/another-project/rehearsals`],
      ["unknown-view", "unknown"],
    ]) {
      await assertFails(setDoc(taskRef(firestoreFor(ownerUid), id), customTaskData(ownerUid, { relatedView })));
    }
    await assertFails(setDoc(taskRef(firestoreFor(ownerUid), "extra-field"), customTaskData(ownerUid, {
      arbitraryPath: "/projects/another-project",
    })));
  });

  it("updates and removes relatedView while keeping legacy fields compatible", async () => {
    const db = firestoreFor(ownerUid);
    const ref = taskRef(db, "editable-related");
    await assertSucceeds(setDoc(ref, customTaskData(ownerUid, { relatedView: "production-dm" })));
    await assertSucceeds(updateDoc(ref, {
      relatedView: "production-assets", updatedAt: serverTimestamp(), updatedByUid: ownerUid,
    }));
    await assertSucceeds(updateDoc(ref, {
      relatedView: deleteField(), updatedAt: serverTimestamp(), updatedByUid: ownerUid,
    }));
    strictEqual((await getDoc(ref)).data()?.relatedView, undefined);

    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(taskRef(context.firestore(), "legacy-related"), {
        title: "旧タスク", stage: "", category_parent: "制作", category_child: "広報",
        done: false, deadline: "2026-11-20", responsible: "旧担当", legacyMarker: "keep",
      });
    });
    const legacyRef = taskRef(db, "legacy-related");
    await assertSucceeds(updateDoc(legacyRef, {
      done: true, status: "complete", updatedAt: serverTimestamp(), updatedByUid: ownerUid,
    }));
    await assertSucceeds(updateDoc(legacyRef, {
      stage: "", category_parent: "制作", category_child: "広報", dueDate: "",
      status: "complete", priority: "normal", assigneeUid: "", assigneeName: "",
      note: "", source: "custom", done: true, relatedView: "people",
      updatedAt: serverTimestamp(), updatedByUid: ownerUid,
    }));
    const legacy = (await getDoc(legacyRef)).data();
    strictEqual(legacy?.legacyMarker, "keep");
    strictEqual(legacy?.deadline, "2026-11-20");
    strictEqual(legacy?.relatedView, "people");
  });
});

describe("task events", () => {
  it("allows owners and editors to create valid events", async () => {
    await assertSucceeds(setDoc(taskEventRef(firestoreFor(ownerUid), "owner-event"), taskEventData(ownerUid)));
    await assertSucceeds(setDoc(taskEventRef(firestoreFor(editorUid), "editor-event"), taskEventData(editorUid, {
      taskId: "custom:task-a",
      taskSource: "customTask",
      section: null,
      eventType: "taskCreated",
      beforeStatus: null,
      afterStatus: "not_started",
    })));
    await assertSucceeds(setDoc(taskEventRef(firestoreFor(editorUid), "updated-event"), taskEventData(editorUid, {
      taskId: "custom:task-a", taskSource: "customTask", section: null,
      eventType: "taskUpdated", beforeStatus: "not_started", afterStatus: "not_started",
    })));
    await assertSucceeds(setDoc(taskEventRef(firestoreFor(ownerUid), "deleted-event"), taskEventData(ownerUid, {
      taskId: "custom:task-a", taskSource: "customTask", section: null,
      eventType: "taskDeleted", beforeStatus: "in_progress", afterStatus: "in_progress",
    })));
    await assertSucceeds(setDoc(taskEventRef(firestoreFor(editorUid), "changes-event"), taskEventData(editorUid, {
      taskId: "custom:task-a", taskSource: "customTask", section: "dm",
      eventType: "taskUpdated", beforeStatus: "not_started", afterStatus: "not_started",
      changes: {
        title: { before: "旧タイトル", after: "新タイトル" },
        dueDate: { before: "", after: "2026-11-01" },
        priority: { before: "normal", after: "high" },
      },
    })));
    await assertSucceeds(setDoc(taskEventRef(firestoreFor(ownerUid), "dynamic-created"), taskEventData(ownerUid, {
      taskId: "standard:venue:documents:document-a", taskSource: "standard", section: "venue",
      eventType: "taskCreated", beforeStatus: null, afterStatus: "not_started",
    })));
    await assertSucceeds(setDoc(taskEventRef(firestoreFor(ownerUid), "dynamic-deleted"), taskEventData(ownerUid, {
      taskId: "accounting-custom:custom-a", taskSource: "accountingCustom", section: "accounting",
      eventType: "taskDeleted", beforeStatus: "completed", afterStatus: "completed",
    })));
  });

  it("allows members to read and denies nonmembers", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(taskEventRef(context.firestore()), { ...taskEventData(ownerUid), occurredAt: new Date() });
    });
    await assertSucceeds(getDocs(collection(firestoreFor(ownerUid), "projects", projectId, "taskEvents")));
    await assertSucceeds(getDocs(collection(firestoreFor(viewerUid), "projects", projectId, "taskEvents")));
    await assertFails(getDoc(taskEventRef(firestoreFor(outsiderUid))));
  });

  it("denies viewers, nonmembers, and user impersonation", async () => {
    await assertFails(setDoc(taskEventRef(firestoreFor(viewerUid), "viewer-event"), taskEventData(viewerUid)));
    await assertFails(setDoc(taskEventRef(firestoreFor(outsiderUid), "outsider-event"), taskEventData(outsiderUid)));
    await assertFails(setDoc(taskEventRef(firestoreFor(editorUid), "forged-event"), taskEventData(ownerUid)));
  });

  it("enforces event semantics and source IDs", async () => {
    const db = firestoreFor(ownerUid);
    await assertFails(setDoc(taskEventRef(db, "duplicate-event"), taskEventData(ownerUid, { eventType: "statusChanged" })));
    await assertFails(setDoc(taskEventRef(db, "bad-source"), taskEventData(ownerUid, { taskSource: "customTask" })));
    await assertFails(setDoc(taskEventRef(db, "client-time"), taskEventData(ownerUid, { occurredAt: new Date() })));
    await assertFails(setDoc(taskEventRef(db, "standard-deletion"), taskEventData(ownerUid, { eventType: "taskDeleted" })));
  });

  it("validates change keys, values, sizes, and allowed event types", async () => {
    const db = firestoreFor(ownerUid);
    const updated = {
      taskId: "custom:task-a", taskSource: "customTask", section: null,
      eventType: "taskUpdated", beforeStatus: "not_started", afterStatus: "not_started",
    };
    await assertFails(setDoc(taskEventRef(db, "empty-changes"), taskEventData(ownerUid, { ...updated, changes: {} })));
    await assertFails(setDoc(taskEventRef(db, "unknown-change"), taskEventData(ownerUid, {
      ...updated, changes: { note: { before: "秘密", after: "別の秘密" } },
    })));
    await assertFails(setDoc(taskEventRef(db, "oversized-change"), taskEventData(ownerUid, {
      ...updated, changes: { title: { before: "旧", after: "x".repeat(201) } },
    })));
    await assertFails(setDoc(taskEventRef(db, "bad-priority"), taskEventData(ownerUid, {
      ...updated, changes: { priority: { before: "normal", after: "urgent" } },
    })));
    await assertFails(setDoc(taskEventRef(db, "bad-due-date"), taskEventData(ownerUid, {
      ...updated, changes: { dueDate: { before: "", after: "来週" } },
    })));
    await assertFails(setDoc(taskEventRef(db, "create-with-changes"), taskEventData(ownerUid, {
      taskId: "custom:task-a", taskSource: "customTask", section: null,
      eventType: "taskCreated", beforeStatus: null, afterStatus: "not_started",
      changes: { title: { before: "", after: "追加" } },
    })));
  });

  it("keeps task events append-only", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(taskEventRef(context.firestore()), { ...taskEventData(ownerUid), occurredAt: new Date() });
    });
    const ref = taskEventRef(firestoreFor(ownerUid));
    await assertFails(updateDoc(ref, { taskTitle: "改ざん" }));
    await assertFails(deleteDoc(ref));
  });
});

describe("feedback", () => {
  it("allows owners, editors, and viewers to create their own feedback", async () => {
    await assertSucceeds(setDoc(feedbackRef(firestoreFor(ownerUid), "owner-feedback"), feedbackData(ownerUid, "owner")));
    await assertSucceeds(setDoc(feedbackRef(firestoreFor(editorUid), "editor-feedback"), feedbackData(editorUid, "editor")));
    await assertSucceeds(setDoc(feedbackRef(firestoreFor(viewerUid), "viewer-feedback"), feedbackData(viewerUid, "viewer")));
  });

  it("denies feedback creation by a non-member", async () => {
    await assertFails(setDoc(feedbackRef(firestoreFor(outsiderUid)), feedbackData(outsiderUid, "viewer")));
  });

  it("allows members to read feedback and denies non-members", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(feedbackRef(context.firestore()), { ...feedbackData(ownerUid, "owner"), createdAt: new Date(), updatedAt: new Date() });
    });
    await assertSucceeds(getDoc(feedbackRef(firestoreFor(ownerUid))));
    await assertSucceeds(getDocs(collection(firestoreFor(editorUid), "projects", projectId, "feedback")));
    await assertSucceeds(getDocs(collection(firestoreFor(viewerUid), "projects", projectId, "feedback")));
    await assertFails(getDoc(feedbackRef(firestoreFor(outsiderUid))));
  });

  it("denies reporter UID and role impersonation", async () => {
    await assertFails(setDoc(feedbackRef(firestoreFor(editorUid), "uid-spoof"), feedbackData(ownerUid, "editor")));
    await assertFails(setDoc(feedbackRef(firestoreFor(editorUid), "role-spoof"), feedbackData(editorUid, "owner")));
  });

  it("requires the initial status, empty admin note, and server timestamps", async () => {
    await assertFails(setDoc(feedbackRef(firestoreFor(viewerUid), "status-spoof"), { ...feedbackData(viewerUid, "viewer"), status: "resolved" }));
    await assertFails(setDoc(feedbackRef(firestoreFor(viewerUid), "note-spoof"), { ...feedbackData(viewerUid, "viewer"), adminNote: "事前メモ" }));
    await assertFails(setDoc(feedbackRef(firestoreFor(viewerUid), "time-spoof"), { ...feedbackData(viewerUid, "viewer"), createdAt: new Date(0) }));
  });

  it("allows an owner to update only status, admin note, and updatedAt", async () => {
    const ref = feedbackRef(firestoreFor(ownerUid));
    await assertSucceeds(setDoc(ref, feedbackData(ownerUid, "owner")));
    await assertSucceeds(updateDoc(ref, { status: "planned", adminNote: "次回対応", updatedAt: serverTimestamp() }));
    const feedback = await getDoc(ref);
    strictEqual(feedback.data()?.status, "planned");
    strictEqual(feedback.data()?.adminNote, "次回対応");
  });

  it("denies feedback updates by editors and viewers", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(feedbackRef(context.firestore()), { ...feedbackData(viewerUid, "viewer"), createdAt: new Date(), updatedAt: new Date() });
    });
    const update = { status: "resolved", adminNote: "対応済み", updatedAt: serverTimestamp() };
    await assertFails(updateDoc(feedbackRef(firestoreFor(editorUid)), update));
    await assertFails(updateDoc(feedbackRef(firestoreFor(viewerUid)), update));
  });

  it("denies body and reporter metadata changes even by an owner", async () => {
    const ref = feedbackRef(firestoreFor(ownerUid));
    await assertSucceeds(setDoc(ref, feedbackData(ownerUid, "owner")));
    await assertFails(updateDoc(ref, { body: "改ざん", updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(ref, { reporterName: "別人", updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(ref, { reporterUid: editorUid, updatedAt: serverTimestamp() }));
  });

  it("denies feedback deletion for every role", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(feedbackRef(context.firestore()), { ...feedbackData(ownerUid, "owner"), createdAt: new Date(), updatedAt: new Date() });
    });
    await assertFails(deleteDoc(feedbackRef(firestoreFor(ownerUid))));
    await assertFails(deleteDoc(feedbackRef(firestoreFor(editorUid))));
    await assertFails(deleteDoc(feedbackRef(firestoreFor(viewerUid))));
  });
});

describe("member profile sync", () => {
  it("allows a member to synchronize only their own display name and email", async () => {
    const db = firestoreFor(editorUid);
    await assertSucceeds(updateDoc(memberRef(db, editorUid), {
      displayName: "Editor Name",
      email: `${editorUid}@example.test`,
      profileUpdatedAt: serverTimestamp(),
    }));
    const member = await getDoc(memberRef(db, editorUid));
    strictEqual(member.data()?.displayName, "Editor Name");
    strictEqual(member.data()?.role, "editor");
  });

  it("denies self role changes and changes to another member profile", async () => {
    const editorDb = firestoreFor(editorUid);
    await assertFails(updateDoc(memberRef(editorDb, editorUid), { role: "owner", profileUpdatedAt: serverTimestamp() }));
    await assertFails(updateDoc(memberRef(editorDb, viewerUid), {
      displayName: "Changed",
      email: `${editorUid}@example.test`,
      profileUpdatedAt: serverTimestamp(),
    }));
    await assertFails(updateDoc(memberRef(firestoreFor(ownerUid), viewerUid), {
      displayName: "Owner changed this",
      email: `${viewerUid}@example.test`,
      profileUpdatedAt: serverTimestamp(),
    }));
  });
});

describe("user link reservations", () => {
  beforeEach(async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore();
      await setDoc(reservationRef(db), {
        personId: "participant-a",
        email: "person@example.test",
        status: "pending",
        createdAt: new Date(),
        createdByUid: ownerUid,
        updatedAt: new Date(),
        updatedByUid: ownerUid,
        claimedAt: null,
        claimedByUid: null,
        cancelledAt: null,
      });
      await setDoc(reservationLockRef(db), {
        reservationId: "reservation-a",
        email: "person@example.test",
        updatedAt: new Date(),
      });
    });
  });

  it("allows owners and editors to read reservations but hides them from viewers", async () => {
    await assertSucceeds(getDoc(reservationRef(firestoreFor(ownerUid))));
    await assertSucceeds(getDocs(collection(
      firestoreFor(editorUid),
      "projects",
      projectId,
      "userLinkReservations"
    )));
    await assertFails(getDoc(reservationRef(firestoreFor(viewerUid))));
    await assertFails(getDoc(reservationRef(firestoreFor(outsiderUid))));
  });

  it("denies all client writes and all access to reservation locks", async () => {
    await assertFails(setDoc(reservationRef(firestoreFor(ownerUid), "forged"), {
      personId: "participant-a",
      email: "forged@example.test",
      status: "pending",
    }));
    await assertFails(updateDoc(reservationRef(firestoreFor(editorUid)), {
      status: "claimed",
    }));
    await assertFails(deleteDoc(reservationRef(firestoreFor(ownerUid))));
    await assertFails(getDoc(reservationLockRef(firestoreFor(ownerUid))));
    await assertFails(setDoc(reservationLockRef(firestoreFor(ownerUid), "forged"), {
      reservationId: "forged",
    }));
  });
});

describe("member invites", () => {
  it("allows only an owner to create editor or viewer invites", async () => {
    await assertSucceeds(setDoc(inviteRef(firestoreFor(ownerUid)), inviteData()));
    await assertFails(setDoc(inviteRef(firestoreFor(editorUid), "editor-target@example.test"), inviteData("editor-target@example.test")));
    await assertFails(setDoc(inviteRef(firestoreFor(viewerUid), "viewer-target@example.test"), inviteData("viewer-target@example.test")));
    await assertFails(setDoc(inviteRef(firestoreFor(outsiderUid), "outsider-target@example.test"), inviteData("outsider-target@example.test")));
    await assertFails(setDoc(inviteRef(firestoreFor(ownerUid), "owner-target@example.test"), inviteData("owner-target@example.test", "owner")));
  });

  it("prevents duplicate pending invites at the deterministic email path", async () => {
    const ref = inviteRef(firestoreFor(ownerUid));
    await assertSucceeds(setDoc(ref, inviteData()));
    await assertFails(setDoc(ref, inviteData()));
  });

  it("allows only an owner to restart a revoked invite with a new role and reset delivery state", async () => {
    const ownerDb = firestoreFor(ownerUid);
    const ref = inviteRef(ownerDb);
    await assertSucceeds(setDoc(ref, inviteData()));
    await assertSucceeds(updateDoc(ref, { status: "revoked", updatedAt: serverTimestamp() }));
    await assertFails(setDoc(inviteRef(firestoreFor(editorUid)), inviteData(invitedEmail, "viewer")));
    await assertFails(setDoc(inviteRef(firestoreFor(viewerUid)), inviteData(invitedEmail, "viewer")));
    await assertSucceeds(setDoc(ref, inviteData(invitedEmail, "viewer")));
    const restarted = (await getDoc(ref)).data();
    strictEqual(restarted?.status, "pending");
    strictEqual(restarted?.role, "viewer");
    strictEqual(restarted?.acceptedAt, null);
    strictEqual(restarted?.emailStatus, "not_sent");
    strictEqual(restarted?.emailSentAt, null);
    strictEqual(restarted?.emailLastError, null);
    strictEqual(restarted?.emailSendCount, 0);
    strictEqual(restarted?.emailLastAttemptAt, null);
  });

  it("allows an owner to restart accepted history after the member is no longer present", async () => {
    await testEnv.withSecurityRulesDisabled(async (context) => {
      await setDoc(inviteRef(context.firestore()), {
        ...inviteData(),
        status: "accepted",
        acceptedAt: new Date("2026-10-01T00:00:00Z"),
        emailStatus: "sent",
        emailSentAt: new Date("2026-09-30T00:00:00Z"),
        emailSendCount: 2,
        emailLastAttemptAt: new Date("2026-09-30T00:00:00Z"),
      });
    });
    const ownerDb = firestoreFor(ownerUid);
    await assertSucceeds(setDoc(inviteRef(ownerDb), inviteData(invitedEmail, "editor")));
    const restarted = (await getDoc(inviteRef(ownerDb))).data();
    strictEqual(restarted?.status, "pending");
    strictEqual(restarted?.acceptedAt, null);
    strictEqual(restarted?.emailStatus, "not_sent");
    strictEqual(restarted?.emailSendCount, 0);
  });

  it("prevents a client from forging the initial email delivery state", async () => {
    await assertFails(setDoc(inviteRef(firestoreFor(ownerUid)), {
      ...inviteData(),
      emailStatus: "sent",
      emailSentAt: serverTimestamp(),
      emailSendCount: 1,
      emailLastAttemptAt: serverTimestamp(),
    }));
  });

  it("allows an invitee to query only their own invites and an owner to list project invites", async () => {
    await assertSucceeds(setDoc(inviteRef(firestoreFor(ownerUid)), inviteData()));
    const invitedDb = firestoreForEmail(invitedUid, invitedEmail);
    await assertSucceeds(getDocs(query(collectionGroup(invitedDb, "memberInvites"), where("email", "==", invitedEmail))));
    await assertSucceeds(getDocs(collection(firestoreFor(ownerUid), "projects", projectId, "memberInvites")));
    await assertFails(getDoc(inviteRef(firestoreForEmail("other-invitee", "other@example.test"))));
  });

  it("allows an owner to revoke a pending invite without rewriting its content", async () => {
    const ref = inviteRef(firestoreFor(ownerUid));
    await assertSucceeds(setDoc(ref, inviteData()));
    await assertSucceeds(updateDoc(ref, { status: "revoked", updatedAt: serverTimestamp() }));
    await assertFails(updateDoc(ref, { status: "pending", role: "viewer", updatedAt: serverTimestamp() }));
  });

  it("atomically claims a pending invite with the invited role and profile", async () => {
    await assertSucceeds(setDoc(inviteRef(firestoreFor(ownerUid)), inviteData()));
    const invitedDb = firestoreForEmail(invitedUid, invitedEmail);
    await assertSucceeds(claimInvite(invitedDb));
    const project = await getDoc(projectRef(invitedDb));
    const member = await getDoc(memberRef(invitedDb, invitedUid));
    const invite = await getDoc(inviteRef(invitedDb));
    strictEqual(project.data()?.memberUids.includes(invitedUid), true);
    strictEqual(member.data()?.role, "editor");
    strictEqual(member.data()?.displayName, "Invited User");
    strictEqual(member.data()?.email, invitedEmail);
    strictEqual(invite.data()?.status, "accepted");
  });

  it("denies another email and a revoked invite from being claimed", async () => {
    await assertSucceeds(setDoc(inviteRef(firestoreFor(ownerUid)), inviteData()));
    await assertFails(claimInvite(firestoreForEmail("wrong-user", "wrong@example.test"), "wrong-user", invitedEmail));
    await assertSucceeds(updateDoc(inviteRef(firestoreFor(ownerUid)), { status: "revoked", updatedAt: serverTimestamp() }));
    await assertFails(claimInvite(firestoreForEmail(invitedUid, invitedEmail), invitedUid, invitedEmail, "editor", undefined, false));
  });

  it("denies role escalation and other memberUids changes during claim", async () => {
    await assertSucceeds(setDoc(inviteRef(firestoreFor(ownerUid)), inviteData()));
    const invitedDb = firestoreForEmail(invitedUid, invitedEmail);
    await assertFails(claimInvite(invitedDb, invitedUid, invitedEmail, "owner"));
    await assertFails(claimInvite(invitedDb, invitedUid, invitedEmail, "viewer"));
    await assertFails(claimInvite(invitedDb, invitedUid, invitedEmail, "editor", { memberUids: [invitedUid] }));
  });

  it("denies claiming the same invitation twice", async () => {
    await assertSucceeds(setDoc(inviteRef(firestoreFor(ownerUid)), inviteData()));
    const invitedDb = firestoreForEmail(invitedUid, invitedEmail);
    await assertSucceeds(claimInvite(invitedDb));
    await assertFails(claimInvite(invitedDb, invitedUid, invitedEmail, "editor", undefined, false));
  });
});

describe("server-only LINE integration state", () => {
  it("denies client reads and writes for LINE Login state and identity mappings", async () => {
    const db = firestoreFor(ownerUid);
    const refs = [
      doc(db, "lineLoginStates", "opaque-state-id"),
      doc(db, "lineAuthStates", "opaque-state-id"),
      doc(db, "lineAuthTickets", "opaque-ticket-id"),
      doc(db, "lineSignupAttempts", "opaque-signup-id"),
      doc(db, "lineSignupLocks", "opaque-line-id"),
      doc(db, "lineUserLinks", "opaque-line-user-id"),
      doc(db, "userIntegrations", ownerUid, "providers", "line"),
    ];
    for (const ref of refs) {
      await assertFails(getDoc(ref));
      await assertFails(setDoc(ref, { status: "pending" }));
    }
  });
});

describe("server-only Google Calendar project sync preferences", () => {
  it("denies anonymous and authenticated client reads and writes", async () => {
    for (const db of [firestoreFor(), firestoreFor(ownerUid), firestoreFor(viewerUid)]) {
      const ref = doc(db, "googleCalendarConnections", "uid-a", "projectSettings", projectId);
      await assertFails(getDoc(ref));
      await assertFails(setDoc(ref, {
        projectId,
        rehearsalTypes: ["acting"],
        updatedAt: serverTimestamp(),
      }));
    }
  });
});

describe("server-only account merge state", () => {
  it("denies anonymous and authenticated client reads and writes", async () => {
    for (const db of [firestoreFor(), firestoreFor(ownerUid)]) {
      for (const ref of [
        doc(db, "accountMergeAttempts", "attempt-a"),
        doc(db, "accountMergeLocks", "uid-a"),
        doc(db, "accountMergeAliases", "uid-a"),
      ]) {
        await assertFails(getDoc(ref));
        await assertFails(setDoc(ref, { status: "inventory" }));
      }
    }
  });
});

describe("server-only LINE notification deliveries", () => {
  it("denies anonymous and authenticated client reads and writes", async () => {
    for (const db of [firestoreFor(), firestoreFor(ownerUid)]) {
      const ref = doc(db, "lineNotificationDeliveries", "opaque-delivery-id");
      await assertFails(getDoc(ref));
      await assertFails(setDoc(ref, { status: "pending" }));
    }
  });
});

describe("server-only LINE link history", () => {
  it("denies direct client reads and writes, including owners", async () => {
    for (const db of [firestoreFor(), firestoreFor(ownerUid), firestoreFor(viewerUid)]) {
      const ref = doc(db, "projects", projectId, "lineLinkEvents", "event-a");
      await assertFails(getDoc(ref));
      await assertFails(setDoc(ref, { eventType: "linked" }));
    }
  });
});

describe("server-only rehearsal change notification state", () => {
  it("denies anonymous and authenticated client reads and writes", async () => {
    for (const db of [firestoreFor(), firestoreFor(ownerUid)]) {
      for (const ref of [
        doc(db, "rehearsalChangeNotificationEvents", "opaque-event-id"),
        doc(db, "rehearsalChangeNotificationBatches", "opaque-batch-id"),
      ]) {
        await assertFails(getDoc(ref));
        await assertFails(setDoc(ref, { status: "pending" }));
      }
    }
  });
});

describe("server-only project invite links", () => {
  it("denies public and authenticated client reads and writes", async () => {
    for (const db of [firestoreFor(), firestoreFor(ownerUid)]) {
      const ref = doc(db, "projectInviteLinks", "opaque-token-hash");
      await assertFails(getDoc(ref));
      await assertFails(setDoc(ref, { projectId, role: "viewer", status: "pending" }));
    }
  });
});

describe("server-only rehearsal share state", () => {
  it("denies public and authenticated client access to share credentials", async () => {
    for (const db of [firestoreFor(), firestoreFor(ownerUid)]) {
      const ref = doc(db, "publicRehearsalShares", projectId);
      await assertFails(getDoc(ref));
      await assertFails(setDoc(ref, { enabled: true, token: "secret", tokenHash: "hash" }));
    }
  });
});

it("denies direct Drive folder and approval access to every project role", async () => {
  const path = ["projects", projectId, "driveFolders", "fixture-shared-root"];
  const value = { name: "Fixture", audience: "members", revision: "fixture" };
  await testEnv.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), ...path), value);
  });
  for (const uid of [ownerUid, editorUid, viewerUid, outsiderUid, null]) {
    const db = firestoreFor(uid);
    await assertFails(getDoc(doc(db, ...path)));
    await assertFails(getDocs(collection(db, ...path.slice(0, -1))));
    await assertFails(updateDoc(doc(db, ...path), { audience: "editors" }));
    await assertFails(deleteDoc(doc(db, ...path)));
    await assertFails(setDoc(doc(db, "driveFolderApprovals", projectId), { folders: [path.at(-1)] }));
  }
});

describe("project LINE digest internals", () => {
  it("denies even a project owner direct access to settings, change history and deliveries", async () => {
    const names = ["projectLineChangeSettings", "projectLineChangeEvents", "projectLineChangeBatches",
      "projectLineChangeDeliveries", "projectLineChangeControl"];
    const ownerDb = firestoreFor(ownerUid);
    const outsiderDb = firestoreFor(outsiderUid);
    await testEnv.withSecurityRulesDisabled(async (context) => {
      for (const name of names) await setDoc(doc(context.firestore(), name, projectId), { projectId });
    });
    for (const name of names) {
      await assertFails(getDoc(doc(ownerDb, name, projectId)));
      await assertFails(getDoc(doc(outsiderDb, name, projectId)));
      await assertFails(setDoc(doc(ownerDb, name, projectId), { projectId, forged: true }));
      await assertFails(getDocs(collection(ownerDb, name)));
    }
  });
});
