import { deepStrictEqual, rejects, strictEqual } from "node:assert/strict";
import { after, before, beforeEach, it } from "node:test";
import { deleteApp, getApp, getApps } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { migrateOrganization, restoreOrganizationMigration } from "../lib/server/organization-migration.ts";
import { createOrganizationProject, listCreatableOrganizations } from "../lib/server/organization-projects.ts";
import { createOrganizationProjectHandlers } from "../lib/server/organization-project-handler.ts";

const firebaseProjectId = "seisakuboard-conflict-test";
let db;
let invites;
const org = (id) => db.collection("organizations").doc(id);
const project = (id) => db.collection("projects").doc(id);
const adminUid = "fixture-admin";
const otherUid = "fixture-other-admin";
const member = (ref, uid) => ref.collection(ref.parent.id === "organizations" ? "organizationMembers" : "members").doc(uid);
const manifest = (projectIds) => ({ firebaseProjectId, organizationId: "migrated-fixture",
  name: "Fixture Migration", adminUids: [adminUid], projectIds });

async function clear() {
  for (const name of ["projects", "organizations", "projectInviteLinks", "organizationMigrationReceipts"]) {
    await db.recursiveDelete(db.collection(name));
  }
}
before(async () => {
  if (!/^(127\.0\.0\.1|localhost):\d+$/.test(process.env.FIRESTORE_EMULATOR_HOST ?? "")) {
    throw new Error("A loopback Firestore Emulator is required");
  }
  process.env.GCLOUD_PROJECT = firebaseProjectId;
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = firebaseProjectId;
  invites = await import("../lib/server/project-invite-links.ts");
  db = getFirestore();
});
beforeEach(clear);
after(async () => {
  if (db) await clear();
  await Promise.all(getApps().map((app) => deleteApp(app)));
});

it("only lists authorized organizations and atomically creates an owner and project without changing invitations", async () => {
  await Promise.all([
    org("fixture-a").set({ active: true, name: "Fixture A" }),
    org("fixture-b").set({ active: true, name: "Fixture B" }),
    org("inactive").set({ active: false, name: "Inactive" }),
    member(org("fixture-a"), adminUid).set({ uid: adminUid, role: "admin" }),
    member(org("fixture-b"), adminUid).set({ uid: adminUid, role: "member" }),
    member(org("fixture-b"), otherUid).set({ uid: otherUid, role: "admin" }),
    member(org("inactive"), adminUid).set({ uid: adminUid, role: "admin" }),
  ]);
  const handlers = createOrganizationProjectHandlers({
    verifyIdToken: async () => ({ uid: adminUid, name: "Fixture Admin" }),
    list: (uid) => listCreatableOrganizations(db, uid),
    create: (creator, data) => createOrganizationProject(db, creator, data),
  });
  const url = "https://app.test/api/projects";
  const headers = { Authorization: "Bearer fixture" };
  const response = await handlers.GET(new Request(url, { headers }));
  deepStrictEqual(await response.json(), { organizations: [{ id: "fixture-a", name: "Fixture A" }] });
  for (const [organizationId, expected] of [[undefined, 400], ["fixture-b", 403], ["inactive", 403], ["missing", 403]]) {
    const denied = await handlers.POST(new Request(url, { method: "POST", headers, body: JSON.stringify({ title: "No", organizationId }) }));
    strictEqual(denied.status, expected);
  }
  strictEqual((await db.collection("projects").get()).empty, true);
  const created = await handlers.POST(new Request(url, { method: "POST", headers,
    body: JSON.stringify({ organizationId: "fixture-a", title: " Fixture Performance " }) }));
  strictEqual(created.status, 201);
  const { projectId } = await created.json();
  const show = (await project(projectId).get()).data();
  strictEqual(show.organizationId, "fixture-a");
  strictEqual(show.title, "Fixture Performance");
  deepStrictEqual(show.memberUids, [adminUid]);
  strictEqual((await member(project(projectId), adminUid).get()).data().role, "owner");
  const invite = await invites.createProjectInviteLink({ uid: adminUid, projectId, appOrigin: "https://app.test" });
  const rawToken = new URLSearchParams(new URL(invite.url).hash.slice(1)).get("token");
  strictEqual((await invites.claimProjectInviteLink({ uid: otherUid, rawToken })).outcome, "claimed");
  strictEqual((await member(project(projectId), otherUid).get()).data().role, "viewer");
  strictEqual((await member(org("fixture-a"), otherUid).get()).exists, false);
  strictEqual((await project(projectId).get()).data().organizationId, "fixture-a");
});

it("keeps dry-run read-only, changes only listed projects, and can resume after an ambiguous completion", async () => {
  await Promise.all([project("selected").set({ title: "Selected" }), project("excluded").set({ title: "Excluded" })]);
  const input = manifest(["selected"]);
  const plan = await migrateOrganization(getApp(), input);
  strictEqual(plan.appliedWrites, 0);
  strictEqual(plan.assignments, 1);
  strictEqual((await org(input.organizationId).get()).exists, false);
  strictEqual(Object.hasOwn((await project("selected").get()).data(), "organizationId"), false);
  const result = await migrateOrganization(getApp(), input, { confirmHash: plan.hash });
  strictEqual(result.appliedWrites, 3);
  strictEqual((await project("selected").get()).data().organizationId, input.organizationId);
  strictEqual(Object.hasOwn((await project("excluded").get()).data(), "organizationId"), false);
  strictEqual((await member(org(input.organizationId), adminUid).get()).data().role, "admin");
  const resumed = await migrateOrganization(getApp(), input, { confirmHash: plan.hash });
  strictEqual(resumed.appliedWrites, 0);
  strictEqual(resumed.alreadyAssigned, 1);
  strictEqual(resumed.existingAdmins, 1);
});

it("stops a stale plan or conflicting assignment atomically without touching the other targets", async () => {
  const input = manifest(["a", "b"]);
  await Promise.all([project("a").set({ title: "First" }), project("b").set({ title: "Second" })]);
  const old = await migrateOrganization(getApp(), input);
  await project("b").update({ title: "Edited since approval" });
  await rejects(() => migrateOrganization(getApp(), input, { confirmHash: old.hash }), /plan changed/);
  strictEqual((await org(input.organizationId).get()).exists, false);
  await project("b").update({ organizationId: "another-organization" });
  const conflict = await migrateOrganization(getApp(), input);
  strictEqual(conflict.blocked, true);
  await rejects(() => migrateOrganization(getApp(), input, { confirmHash: conflict.hash }), /conflicts/);
  strictEqual((await org(input.organizationId).get()).exists, false);
  strictEqual((await project("a").get()).data().organizationId, undefined);
  strictEqual((await project("b").get()).data().organizationId, "another-organization");
});

it("does not promote an existing ordinary organization member or reactivate orphan roles", async () => {
  const input = manifest([]);
  const target = org(input.organizationId);
  const existing = member(target, adminUid);
  await existing.set({ uid: adminUid, role: "admin" });
  const orphan = await migrateOrganization(getApp(), input);
  strictEqual(orphan.blocked, true);
  await rejects(() => migrateOrganization(getApp(), input, { confirmHash: orphan.hash }), /conflicts/);
  strictEqual((await target.get()).exists, false);
  await target.set({ active: true, name: input.name });
  await existing.update({ role: "member" });
  const conflict = await migrateOrganization(getApp(), input);
  strictEqual(conflict.adminConflicts, 1);
  await rejects(() => migrateOrganization(getApp(), input, { confirmHash: conflict.hash }), /conflicts/);
  strictEqual((await existing.get()).data().role, "member");
});

async function applyFixtureMigration(input) {
  const plan = await migrateOrganization(getApp(), input);
  return migrateOrganization(getApp(), input, { confirmHash: plan.hash });
}

it("restores only migration writes and preserves existing organization data, membership, and project content", async () => {
  const input = { ...manifest(["selected", "existing"]), adminUids: [adminUid, otherUid] };
  const target = org(input.organizationId);
  const existing = { title: "Already assigned", organizationId: target.id };
  const selected = { title: "Selected", memberUids: [adminUid] };
  await Promise.all([
    target.set({ name: input.name, active: true }),
    member(target, otherUid).set({ uid: otherUid, role: "admin" }),
    project("selected").set(selected),
    project("existing").set(existing),
    project("another").set({ organizationId: "another-org" }),
  ]);
  const { receiptId } = await applyFixtureMigration(input);
  const plan = await restoreOrganizationMigration(getApp(), receiptId);
  strictEqual(plan.blocked, false);
  strictEqual(plan.appliedWrites, 0);
  deepStrictEqual(plan.assignedProjectIds, ["selected"]);
  strictEqual((await member(target, adminUid).get()).exists, true);
  await restoreOrganizationMigration(getApp(), receiptId, { confirmHash: plan.hash });
  deepStrictEqual((await project("selected").get()).data(), selected);
  deepStrictEqual((await project("existing").get()).data(), existing);
  strictEqual((await project("another").get()).data().organizationId, "another-org");
  strictEqual((await member(target, otherUid).get()).data().role, "admin");
  strictEqual((await member(target, adminUid).get()).exists, false);
  strictEqual((await target.get()).exists, true);
  await rejects(() => restoreOrganizationMigration(getApp(), receiptId, { confirmHash: plan.hash }), /already restored/);
});

it("removes an unused organization created by the migration and rejects a wrong restore hash", async () => {
  const input = manifest(["selected"]);
  await project("selected").set({ title: "Selected" });
  const { receiptId } = await applyFixtureMigration(input);
  const plan = await restoreOrganizationMigration(getApp(), receiptId);
  strictEqual(plan.writes, 3);
  await rejects(() => restoreOrganizationMigration(getApp(), receiptId, { confirmHash: receiptId }), /plan changed/);
  const report = await restoreOrganizationMigration(getApp(), receiptId, { confirmHash: plan.hash });
  strictEqual(report.appliedWrites, 3);
  strictEqual((await org(input.organizationId).get()).exists, false);
  strictEqual((await member(org(input.organizationId), adminUid).get()).exists, false);
  deepStrictEqual((await project("selected").get()).data(), { title: "Selected" });
});

it("stops all restore writes when a migrated project changes after restore dry-run", async () => {
  const input = manifest(["first", "second"]);
  await Promise.all(input.projectIds.map((id) => project(id).set({ title: id })));
  const { receiptId } = await applyFixtureMigration(input);
  const plan = await restoreOrganizationMigration(getApp(), receiptId);
  strictEqual(plan.blocked, false);
  await project("second").update({ title: "Changed" });
  strictEqual((await restoreOrganizationMigration(getApp(), receiptId)).conflict, "changed_since_migration");
  await rejects(() => restoreOrganizationMigration(getApp(), receiptId, { confirmHash: plan.hash }), /restore conflicts/);
  strictEqual((await project("first").get()).data().organizationId, input.organizationId);
  strictEqual((await member(org(input.organizationId), adminUid).get()).exists, true);
});

it("refuses restore if a project now references the organization or additional member data exists", async () => {
  const input = manifest([]);
  const { receiptId } = await applyFixtureMigration(input);
  const plan = await restoreOrganizationMigration(getApp(), receiptId);
  const newId = await createOrganizationProject(db, { uid: adminUid }, { title: "New", organizationId: input.organizationId });
  await rejects(() => restoreOrganizationMigration(getApp(), receiptId, { confirmHash: plan.hash }), /restore conflicts/);
  strictEqual((await project(newId).get()).exists, true);
  await db.recursiveDelete(project(newId));
  const target = org(input.organizationId);
  await member(target, otherUid).set({ uid: otherUid, role: "member" });
  strictEqual((await restoreOrganizationMigration(getApp(), receiptId)).conflict, "changed_since_migration");
  await member(target, otherUid).delete();
  await member(target, adminUid).collection("extra").doc("reference").set({ active: true });
  strictEqual((await restoreOrganizationMigration(getApp(), receiptId)).conflict, "unsupported_reference");
  await rejects(() => restoreOrganizationMigration(getApp(), receiptId, { confirmHash: plan.hash }), /restore conflicts/);
  strictEqual((await target.get()).exists, true);
});
