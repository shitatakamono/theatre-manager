import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getLineUserLinkId } from "../lib/line-account-link.ts";
import { runInsertionShippingAlerts, shippingSettings } from "../lib/server/insertion-shipping-alert.ts";
import { DEFAULT_INSERTION_SHIPPING } from "../lib/insertion-shipping.ts";
import { sendLinePushTextMessage } from "../lib/server/line-messaging.ts";

assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? "", /^(127\.0\.0\.1|localhost):\d+$/);
const app = initializeApp({ projectId: "seisakuboard-conflict-test" }, "shipping-alert-test");
const db = getFirestore(app);
const settings = db.doc("insertionShippingAlertSettings/a");
const day = "2026-12-30";
const at = (minute) => new Date(Date.parse(`${day}T09:00:00+09:00`) + minute * 60_000);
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
const performance = (id) => db.doc(`projects/a/externalPerformances/${id}`);
const rejectingSender = (status, received) => async (payload) => {
  received.push(payload);
  await sendLinePushTextMessage({ ...payload, accessToken: "PRIVATE_TOKEN",
    fetchImpl: async () => new Response(null, { status }) });
};

async function linkRecipient(uid, lineUserId) {
  await Promise.all([
    db.doc(`userIntegrations/${uid}/providers/line`).set({ provider: "line", status: "linked", lineUserId }),
    db.doc(`lineUserLinks/${getLineUserLinkId(lineUserId)}`).set({ uid, lineUserId }),
  ]);
}

function failTransaction(number, error) {
  let calls = 0;
  return new Proxy(db, { get(target, key) {
    if (key === "runTransaction") return (...args) => ++calls === number ? Promise.reject(error) : target.runTransaction(...args);
    const value = Reflect.get(target, key, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
}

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

test("automatic arrivals are sent once with their time window and legacy preview-only cases stay silent", async () => {
  const shared = { method: "postal", status: "confirmed", quantity: 150, dateTimeText: "2027-01-03" };
  await performance("legacy-preview").set({ organizationName: "既存補完のみ", performanceName: "折込", insertion: shared });
  await performance("auto").set({ organizationName: "自動連動", performanceName: "折込", insertion: {
    ...shared, insertionDate: "2027-01-03", shipping: { ...DEFAULT_INSERTION_SHIPPING, arrivalDate: "2027-01-03",
      arrivalMode: "auto", arrivalWindow: "14-16" },
  } });
  await performance("dormant").set({ organizationName: "持込", performanceName: "折込", insertion: {
    ...shared, method: "with_work", shipping: { ...DEFAULT_INSERTION_SHIPPING, arrivalDate: "2027-01-03", arrivalMode: "manual" },
  } });
  const received = [];
  const send = async (payload) => { received.push(payload); };
  await run(send);
  await run(send, 10);
  assert.equal(received.length, 1);
  assert.match(received[0].text, /折込日 2027-01-03｜必着 2027-01-03 14:00〜16:00｜発送期限 2026-12-30/);
  assert.doesNotMatch(received[0].text, /既存補完のみ|持込/);
});

test("retry uses an identical key, recipient and body", async () => {
  await record("test");
  const received = [];
  await run(async (payload) => { received.push(payload); throw new Error("mock timeout"); });
  await performance("test").update({ "insertion.note": "PRIVATE_MEMO", updatedAt: Timestamp.fromDate(at(5)) });
  const result = await run(async (payload) => { received.push(payload); }, 10);
  assert.equal(received.length, 2);
  assert.deepEqual(received[0], received[1]);
  assert.equal(result.retryCount, 1);
  assert.equal(result.acceptedCount, 1);
});

for (const [label, modify] of [
  ["disabled", () => settings.update({ enabled: false })],
  ["assignee removed", () => settings.update({ recipientUids: ["unlinked"], revision: "b" })],
  ["assignee no longer a member", () => db.doc("projects/a").update({ memberUids: ["owner", "unlinked"] })],
  ["LINE unlinked", () => db.doc("userIntegrations/linked/providers/line").delete()],
  ["LINE destination changed", () => linkRecipient("linked", `U${"b".repeat(32)}`)],
  ["deadline changed", () => db.doc("projects/a/externalPerformances/test").update({ "insertion.shipping.overrideDate": "2026-12-28" })],
  ["shipped", () => db.doc("projects/a/externalPerformances/test").update({ "insertion.shipping.shippedDate": day })],
  ["cancelled", () => db.doc("projects/a/externalPerformances/test").update({ "insertion.status": "cancelled" })],
]) {
  test(`does not retry after ${label}`, async () => {
    await record("test");
    let attempts = 0;
    await run(async () => { attempts++; throw new Error("mock timeout"); });
    await modify();
    const result = await run(async () => { attempts++; }, 10);
    assert.equal(attempts, 1);
    assert.equal(result.cancelledCount, 1);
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

for (const [label, patch] of [
  ["ships one case", { "insertion.shipping.shippedDate": day }],
  ["changes one deadline to another qualifying day", { "insertion.shipping.overrideDate": "2026-12-29" }],
]) {
  test(`confirmed HTTP 429 gets a new key for only the original cases still eligible when it ${label}`, async () => {
    await Promise.all([record("first"), record("remaining")]);
    const received = [];
    const first = await run(rejectingSender(429, received));
    assert.equal(first.failedCount, 1);
    assert.equal(first.reasons.line_rate_limited, 1);
    await performance("first").update(patch);
    await record("late-case");
    await performance("late-case").update({ createdAt: Timestamp.fromDate(at(5)) });
    const retry = await run(async (payload) => { received.push(payload); }, 10);
    assert.equal(retry.retryCount, 1);
    assert.equal(retry.caseCount, 1);
    assert.notEqual(received[0].retryKey, received[1].retryKey);
    assert.match(received[1].text, /remaining/);
    assert.doesNotMatch(received[1].text, /first|late-case/);
  });
}

test("permanent HTTP 400 is recorded and not retried", async () => {
  await record("first");
  const received = [];
  const initial = await run(rejectingSender(400, received));
  assert.equal(initial.reasons.line_request_rejected, 1);
  await run(async (payload) => { received.push(payload); }, 10);
  assert.equal(received.length, 1);
});

test("HTTP 500 followed by HTTP 429 leaves the original key uncertain", async () => {
  await Promise.all([record("first"), record("remaining")]);
  const received = [];
  const initial = await run(rejectingSender(500, received));
  assert.equal(initial.reasons.line_server_error, 1);
  await run(rejectingSender(429, received), 10);
  assert.deepEqual(received[0], received[1]);
  await performance("first").update({ "insertion.shipping.shippedDate": day });
  const result = await run(async (payload) => { received.push(payload); }, 20);
  assert.equal(received.length, 2);
  assert.equal(result.reasons.changed_content_acceptance_unknown, 1);
});

test("lost LINE acknowledgement followed by 409 counts as accepted with the original key and payload", async () => {
  await record("first");
  const received = [];
  const mock = async (payload) => sendLinePushTextMessage({ ...payload, accessToken: "PRIVATE_TOKEN",
    fetchImpl: async (_url, init) => {
      received.push({ body: init.body, key: init.headers["X-Line-Retry-Key"] });
      if (received.length === 1) throw new Error("LINE accepted but acknowledgement was lost");
      return new Response(null, { status: 409, headers: { "x-line-accepted-request-id": "test" } });
    } });
  await run(mock);
  const result = await run(mock, 10);
  assert.deepEqual(received[0], received[1]);
  assert.equal(result.acceptedCount, 1);
  assert.equal((await run(mock, 20)).duplicateSkippedCount, 1);
  assert.equal(received.length, 2);
});

test("all original cases shipped leads to cancellation even after a clear rejection", async () => {
  await Promise.all([record("first"), record("remaining")]);
  const received = [];
  await run(rejectingSender(429, received));
  await Promise.all(["first", "remaining"].map((id) => performance(id).update({ "insertion.shipping.shippedDate": day })));
  const result = await run(async (payload) => { received.push(payload); }, 10);
  assert.equal(result.reasons.no_eligible_cases, 1);
  assert.equal(received.length, 1);
});

test("claim errors are isolated across recipients and projects and summary suppresses sensitive details", async () => {
  await linkRecipient("unlinked", `U${"b".repeat(32)}`);
  const otherLine = `U${"c".repeat(32)}`;
  await linkRecipient("other-project", otherLine);
  await db.doc("insertionShippingAlertSettings/b").set({ ...((await settings.get()).data()), recipientUids: ["other-project"] });
  await Promise.all([record("PRIVATE_MESSAGE"), record("other", "2027-01-03", "b")]);
  const error = Object.assign(new Error("PRIVATE_TOKEN PRIVATE_POSTAL_ADDRESS"), { code: 14 });
  const sent = [];
  const result = await runInsertionShippingAlerts({ db: failTransaction(1, error),
    send: async (payload) => { sent.push(payload); }, now: at(0), appUrl: "https://example.test" });
  assert.equal(sent.length, 2);
  assert.equal(sent.some(({ lineUserId }) => lineUserId === otherLine), true);
  assert.equal(result.projectCount, 2);
  assert.equal(result.processingErrorCount, 1);
  assert.equal(result.reasons.firestore_unavailable, 1);
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE_|@example|U[a-c]{32}|https:/);
});

test("failed result persistence keeps the original lease and retry key", async () => {
  await record("test");
  const received = [];
  const send = async (payload) => { received.push(payload); };
  const result = await runInsertionShippingAlerts({ db: failTransaction(2, new Error("storage failed")),
    send, now: at(0), appUrl: "https://example.test" });
  assert.equal(result.acceptedCount, 1);
  assert.equal(result.processingErrorCount, 1);
  await run(send, 3);
  assert.equal(received.length, 1);
  await run(send, 10);
  assert.equal(received.length, 2);
  assert.deepEqual(received[0], received[1]);
});

async function productionFixture() {
  await db.doc("projects/a").update({ staff: [{ id: "production-staff", role: "制作", members: [{ personId: "p1", name: "制作A" }] }] });
  await db.doc("projects/a/people/p1").set({ displayName: "制作A", active: true, linkedUserUid: "linked" });
  await linkRecipient("editor", `U${"e".repeat(32)}`);
  await settings.update({ recipientUids: [...recipients, "editor"], changedAt: Timestamp.fromDate(new Date("2026-12-25T09:00:00+09:00")) });
}
const activeFrom = "2026-12-26T00:00:00+09:00";
const scheduled = (send, now = "2026-12-27T20:00:00+09:00", { slot = "plans", planningActiveFrom = activeFrom } = {}) =>
  runInsertionShippingAlerts({ db, send, now: new Date(now), appUrl: "https://example.test", slot, planningActiveFrom });

test("Sunday 20:00 bundles weekly plus reminders only for current configured production and deduplicates concurrent runs", async () => {
  await productionFixture();
  await record("postal", "2027-01-03");
  await performance("carry").set({ organizationName: "持込先", performanceName: "公演", insertion: {
    method: "with_work", insertionDate: "2026-12-28", workers: "田中、西村", status: "confirmed",
  } });
  const received = [];
  const send = async (payload) => { received.push(payload); };
  assert.equal(await scheduled(send, "2026-12-27T19:59:59+09:00"), null);
  assert.equal(await scheduled(send, undefined, { planningActiveFrom: "" }), null);
  await Promise.all([scheduled(send), scheduled(send)]);
  assert.equal(received.length, 1);
  assert.equal(received[0].lineUserId, line);
  assert.match(received[0].text, /直前リマインドも含みます[\s\S]*対象：2件[\s\S]*田中、西村[\s\S]*発送期限（郵送）・3日後/);
  assert.equal((await scheduled(send, "2026-12-28T20:00:00+09:00")).acceptedCount, 0);
  assert.equal(received.length, 1);
});

test("evening retries reuse the request and stop if the carry-in is completed before retry", async () => {
  await productionFixture();
  await performance("carry").set({ organizationName: "持込先", performanceName: "公演", insertion: {
    method: "without_work", insertionDate: "2026-12-30", status: "confirmed",
  } });
  const received = [];
  const rejection = rejectingSender(500, received);
  await scheduled(rejection);
  await scheduled(rejection, "2026-12-27T20:10:00+09:00");
  assert.deepEqual(received[0], received[1]);
  await performance("carry").update({ "insertion.status": "completed" });
  const last = await scheduled(async (payload) => { received.push(payload); }, "2026-12-27T20:20:00+09:00");
  assert.equal(last.cancelledCount, 1);
  assert.equal(received.length, 2);
});

test("cutover keeps morning due and overdue but avoids advance and same-day duplicates", async () => {
  await productionFixture();
  await Promise.all([record("due", "2026-12-31"), record("overdue", "2026-12-30"), record("advance", "2027-01-03")]);
  const received = [];
  const send = async (payload) => { received.push(payload); };
  await scheduled(send, "2026-12-27T09:00:00+09:00", { slot: "morning" });
  assert.equal(received.length, 2);
  for (const payload of received) {
    assert.match(payload.text, /期限超過[\s\S]*overdue[\s\S]*本日発送期限[\s\S]*due/);
    assert.doesNotMatch(payload.text, /advance/);
  }
  await performance("overdue").update({ organizationName: "moved-to-today", "insertion.shipping.overrideDate": "2026-12-27" });
  await scheduled(send);
  assert.equal(received.length, 3);
  assert.match(received[2].text, /moved-to-today[\s\S]*advance/);
  assert.doesNotMatch(received[2].text, /\/due|\ndue／/);
});

test("retry cutoff is recorded for expired windows and exhausted attempts", async () => {
  await record("test");
  const received = [];
  const send = rejectingSender(500, received);
  await run(send);
  await run(send, 10);
  const result = await run(send, 20);
  assert.equal(result.retriesExhaustedCount, 1);
  assert.equal(result.reasons.retry_attempt_limit, 1);
  await record("other", "2027-01-03", "b");
  await linkRecipient("other-project", `U${"c".repeat(32)}`);
  await db.doc("insertionShippingAlertSettings/b").set({ ...((await settings.get()).data()), recipientUids: ["other-project"] });
  await run(send, 50);
  const expired = await run(send, 60);
  assert.equal(expired.retriesExhaustedCount, 1);
  assert.equal(expired.reasons.retry_window_closed, 1);
  assert.equal(received.length, 4);
});
