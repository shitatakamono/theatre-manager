import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getLineUserLinkId } from "../lib/line-account-link.ts";
import { runInsertionShippingAlerts, shippingSettings } from "../lib/server/insertion-shipping-alert.ts";
import { DEFAULT_INSERTION_SHIPPING } from "../lib/insertion-shipping.ts";

assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? "", /^(127\.0\.0\.1|localhost):\d+$/);
const app = initializeApp({ projectId: "seisakuboard-conflict-test" }, "shipping-alert-test");
const db = getFirestore(app);
const settings = db.doc("insertionShippingAlertSettings/a");
const day = "2026-12-30";
const at = (minute) => new Date(`${day}T09:${String(minute).padStart(2, "0")}:00+09:00`);
const line = `U${"a".repeat(32)}`;
const recipients = ["linked", "unlinked", "other-project"];

beforeEach(async () => {
  await Promise.all(["projects", "userIntegrations", "lineUserLinks", "insertionShippingAlertSettings", "lineNotificationDeliveries"]
    .map((name) => db.recursiveDelete(db.collection(name))));
  const batch = db.batch();
  batch.set(db.doc("projects/a"), { title: "制作公演", memberUids: ["owner", "linked", "unlinked", "editor"] });
  batch.set(db.doc("projects/b"), { title: "他公演", memberUids: ["other-project"] });
  for (const [uid, role] of [["owner", "owner"], ["editor", "editor"], ["linked", "viewer"], ["unlinked", "viewer"]]) {
    batch.set(db.doc(`projects/a/members/${uid}`), { role, displayName: uid, email: "private@example.test" });
  }
  batch.set(db.doc("projects/b/members/other-project"), { role: "viewer" });
  batch.set(db.doc("userIntegrations/linked/providers/line"), { provider: "line", status: "linked", lineUserId: line });
  batch.set(db.doc(`lineUserLinks/${getLineUserLinkId(line)}`), { uid: "linked", lineUserId: line });
  batch.set(settings, { enabled: true, revision: "a", recipientUids: recipients, changedAt: Timestamp.fromDate(new Date("2026-12-29T09:00:00+09:00")) });
  await batch.commit();
});
after(() => deleteApp(app));

function record(id, arrivalDate = "2027-01-03", project = "a") {
  return db.doc(`projects/${project}/externalPerformances/${id}`).set({
    organizationName: id, performanceName: "公演", insertion: { method: "postal", status: "confirmed", quantity: 50,
      postalAddress: "PRIVATE_POSTAL_ADDRESS", shipping: { ...DEFAULT_INSERTION_SHIPPING, arrivalDate } },
  });
}

const run = (send, minute = 0) => runInsertionShippingAlerts({ db, send, now: at(minute), appUrl: "https://example.test" });

test("Owner settings preserve privacy, cannot select outsiders, and reject Editor and Viewer", async () => {
  const result = await shippingSettings(db, "a", "owner");
  assert.deepEqual(result.recipientUids, ["linked", "unlinked"]);
  assert.equal(result.members.find((member) => member.uid === "linked").lineStatus, "linked");
  assert.equal(result.members.find((member) => member.uid === "unlinked").lineStatus, "not_linked");
  assert.doesNotMatch(JSON.stringify(result), /private@example|lineUserId/);
  for (const uid of ["editor", "linked", "other-project"]) {
    await assert.rejects(shippingSettings(db, "a", uid, { enabled: false, recipientUids: [] }), { status: 403 });
  }
  await assert.rejects(shippingSettings(db, "a", "owner", { enabled: true, recipientUids: ["other-project"] }), { status: 400 });
  await shippingSettings(db, "a", "owner", { enabled: false, recipientUids: ["linked"] });
  assert.equal((await settings.get()).get("enabled"), false);
});

test("one aggregate per project, recipient and date across concurrent executions", async () => {
  await Promise.all([record("today"), record("overdue", "2027-01-02"), record("other", "2027-01-03", "b")]);
  const received = [];
  const send = async (payload) => { received.push(payload); };
  await Promise.all([run(send), run(send)]);
  await run(send, 10);
  assert.equal(received.length, 1);
  assert.equal(received[0].lineUserId, line);
  assert.match(received[0].text, /期限超過[\s\S]*overdue[\s\S]*本日発送期限[\s\S]*today/);
  assert.doesNotMatch(received[0].text, /PRIVATE_POSTAL_ADDRESS|other/);
});

test("retry uses an identical key, recipient and body", async () => {
  await record("test");
  const received = [];
  await run(async (payload) => { received.push(payload); throw new Error("mock timeout"); });
  await run(async (payload) => { received.push(payload); }, 10);
  assert.equal(received.length, 2);
  assert.deepEqual(received[0], received[1]);
});

for (const [label, modify] of [
  ["disabled", () => settings.update({ enabled: false })],
  ["assignee removed", () => settings.update({ recipientUids: ["unlinked"], revision: "b" })],
  ["assignee no longer a member", () => db.doc("projects/a").update({ memberUids: ["owner", "unlinked"] })],
  ["LINE unlinked", () => db.doc("userIntegrations/linked/providers/line").delete()],
  ["deadline changed", () => db.doc("projects/a/externalPerformances/test").update({ "insertion.shipping.overrideDate": "2026-12-28" })],
  ["shipped", () => db.doc("projects/a/externalPerformances/test").update({ "insertion.shipping.shippedDate": day })],
  ["cancelled", () => db.doc("projects/a/externalPerformances/test").update({ "insertion.status": "cancelled" })],
]) {
  test(`does not retry after ${label}`, async () => {
    await record("test");
    let attempts = 0;
    await run(async () => { attempts++; throw new Error("mock timeout"); });
    await modify();
    await run(async () => { attempts++; }, 10);
    assert.equal(attempts, 1);
  });
}

test("never backfills appointments added or enabled after the scheduled time", async () => {
  await record("late");
  await db.doc("projects/a/externalPerformances/late").update({ createdAt: Timestamp.fromDate(at(1)) });
  let attempts = 0;
  await run(async () => { attempts++; }, 10);
  await record("another");
  await settings.update({ changedAt: Timestamp.fromDate(at(1)) });
  await run(async () => { attempts++; }, 20);
  assert.equal(attempts, 0);
});
