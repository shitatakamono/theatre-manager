import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { initializeApp, deleteApp } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getLineUserLinkId } from "../lib/line-account-link.ts";
import { LineMessagingError, sendLinePushTextMessage } from "../lib/server/line-messaging.ts";
import {
  CHANGE_EVENTS, latestTokyoCutoff, recordProjectLineChange, TOKYO_DAY_MS,
} from "../lib/server/project-line-change-events.ts";
import { CHANGE_BATCHES, CHANGE_DELIVERIES, prepareProjectLineChanges, sendDueProjectLineChanges } from "../lib/server/project-line-change-delivery.ts";
import { PROJECT_LINE_SETTINGS, projectLineSettings } from "../lib/server/project-line-settings.ts";

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error("Firestore emulator is required");
const app = initializeApp({ projectId: "seisakuboard-conflict-test" });
const db = getFirestore(app);
const project = db.doc("projects/project-a");
const activation = Date.parse("2026-12-12T19:00:00+09:00");
const cutoff = latestTokyoCutoff(activation) + TOKYO_DAY_MS;
const stamp = (value) => Timestamp.fromMillis(value);
const prepare = (scheduledAt = cutoff) => prepareProjectLineChanges({
  db, activation, scheduledAt, appUrl: "https://example.test/", clock: () => scheduledAt,
});
const run = (send, now = cutoff) => sendDueProjectLineChanges({ db, activation, clock: () => now, send });
const insert = (quantity) => ({ performanceName: "外部公演", insertion: { quantity } });

beforeEach(async () => {
  for (const name of ["projects", "userIntegrations", "lineUserLinks", CHANGE_EVENTS, CHANGE_BATCHES,
    CHANGE_DELIVERIES, "projectLineChangeControl", PROJECT_LINE_SETTINGS]) await db.recursiveDelete(db.collection(name));
});
after(async () => { await deleteApp(app); });

async function addMember(uid, role, letter) {
  await project.collection("members").doc(uid).set({ role, displayName: uid });
  if (!letter) return;
  const lineUserId = `U${letter.repeat(32)}`;
  await Promise.all([
    db.doc(`userIntegrations/${uid}/providers/line`).set({ provider: "line", status: "linked", lineUserId }),
    db.doc(`lineUserLinks/${getLineUserLinkId(lineUserId)}`).set({ uid, lineUserId }),
  ]);
  return lineUserId;
}

async function seed() {
  await project.set({
    title: "検証公演", memberUids: ["owner", "staff", "unlinked"],
    staff: [
      { id: "prod", role: "制作", members: [{ personId: "producing" }] },
      { id: "direction", role: "演出", members: [{ personId: "producing" }] },
      { id: "combat", role: "殺陣師", members: [{ personId: "producing" }, { personId: "no-line" }] },
    ],
  });
  await Promise.all([
    project.collection("people").doc("producing").set({ active: true, linkedUserUid: "staff" }),
    project.collection("people").doc("no-line").set({ active: true, linkedUserUid: "unlinked" }),
  ]);
  const [owner, staff] = await Promise.all([addMember("owner", "owner", "a"), addMember("staff", "viewer", "b"), addMember("unlinked", "viewer")]);
  return { owner, staff };
}

async function recorded(id, occurred, recordedAt, overrides = {}) {
  const suffix = `seed-${id}`;
  await db.collection(CHANGE_EVENTS).doc(suffix).set({
    eventId: suffix, projectId: project.id, targetId: id, kind: "insertion", action: "create",
    occurredAt: stamp(occurred), recordedAt: stamp(recordedAt),
    before: null, after: { title: id, quantity: "150部" }, rehearsals: [], participantName: "",
    ...overrides,
  });
}

test("settings require an owner of the same project, distinguish empty settings from reset, and surface unlinked people", async () => {
  await seed();
  const now = Date.now();
  await project.collection("rehearsals").doc("singing").set({ type: "other", customType: "歌唱", startAt: stamp(now + TOKYO_DAY_MS) });
  const initial = await projectLineSettings(db, project.id, "owner");
  assert.equal(initial.settings.insertion, null);
  assert.ok(initial.categories.some(({ label }) => label === "歌唱"));
  assert.ok(initial.recipients.find(({ id }) => id === "staff:combat").people.some(({ lineStatus }) => lineStatus === "not_linked"));
  const custom = { insertion: [], attendance: { stage_combat: ["staff:combat"], japanese_dance: [] } };
  await assert.rejects(projectLineSettings(db, project.id, "staff", custom), { status: 403 });
  await db.doc("projects/project-b").set({ memberUids: ["staff"] });
  await db.doc("projects/project-b/members/staff").set({ role: "owner" });
  await assert.rejects(projectLineSettings(db, "project-b", "owner", custom), { status: 403 });
  assert.deepEqual((await projectLineSettings(db, project.id, "owner", custom)).settings, custom);
  assert.deepEqual((await projectLineSettings(db, "project-b", "staff")).settings, { insertion: null, attendance: {} });
  const reset = { insertion: null, attendance: {} };
  assert.deepEqual((await projectLineSettings(db, project.id, "owner", reset)).settings, reset);
});

test("change capture is idempotent and cuts off history before activation", async () => {
  const occurredAt = stamp(Date.now());
  const input = { db, activation: occurredAt.toMillis() - 1, kind: "insertion", projectId: project.id, targetId: "flyer", occurredAt };
  await recordProjectLineChange({ ...input, eventId: "old", activation: occurredAt.toMillis() + 1, after: insert(99) });
  await recordProjectLineChange({ ...input, eventId: "internal", before: insert(99), after: { ...insert(99), revision: 1 } });
  await Promise.all([1, 2].map(() => recordProjectLineChange({ ...input, eventId: "new", after: insert(100) })));
  await recordProjectLineChange({ ...input, eventId: "change", before: insert(100), after: insert(200) });
  await recordProjectLineChange({ ...input, eventId: "removed", before: insert(200) });
  const events = await db.collection(CHANGE_EVENTS).get();
  assert.equal(events.size, 3);
  assert.deepEqual(new Set(events.docs.map((doc) => doc.get("action"))), new Set(["create", "update", "delete"]));
});

test("historical attendance context includes a rehearsal several weeks ahead and omits notes", async () => {
  await seed();
  const future = latestTokyoCutoff(Date.now()) + 28 * TOKYO_DAY_MS - 5 * 3_600_000;
  const date = new Date(future + 9 * 3_600_000).toISOString().slice(0, 10);
  await project.collection("people").doc("performer").set({
    active: true, displayName: "出演者", attendanceTarget: true, rehearsalParticipationTypes: ["stage_combat"],
  });
  const session = project.collection("rehearsals").doc("r");
  await session.set({ startAt: stamp(future), endAt: stamp(future + 3_600_000), type: "stage_combat" });
  const value = { date, participantId: "performer", status: "absent", publicNote: "機微な事情" };
  const record = project.collection("attendanceRecords").doc(`${date}_performer`);
  const created = await record.set(value);
  await session.delete();
  await recordProjectLineChange({
    db, activation: created.writeTime.toMillis() - 1, eventId: "att", projectId: project.id,
    targetId: record.id, occurredAt: created.writeTime, kind: "attendance", after: value,
  });
  const [event] = (await db.collection(CHANGE_EVENTS).get()).docs;
  assert.equal(event.get("participantName"), "出演者");
  assert.equal(event.get("rehearsals")[0].categories[0].id, "stage_combat");
  assert.equal(event.get("after").status, "absent");
  assert.doesNotMatch(JSON.stringify(event.data()), /機微な事情/);
});

test("overlapping runs send once; cutoff is half-open and late ingestion remains queued for the next day", async () => {
  const { owner, staff } = await seed();
  await recorded("前日変更", cutoff - 1, cutoff - 1);
  await recorded("時刻ちょうど", cutoff, cutoff);
  await recorded("遅延イベント", cutoff - 2, cutoff + 1);
  await recorded("有効化前", activation - 1, cutoff - 3);
  await Promise.all([prepare(cutoff + 5), prepare(cutoff + 100)]);
  const calls = [];
  let simulatedChange = false;
  const send = async (payload) => {
    if (!simulatedChange) {
      simulatedChange = true;
      await recorded("処理中の変更", cutoff + 2, cutoff + 2);
    }
    calls.push(payload);
  };
  await Promise.all([run(send), run(send)]);
  assert.deepEqual(new Set(calls.map(({ lineUserId }) => lineUserId)), new Set([owner, staff]));
  assert.equal(calls.length, 2);
  assert.ok(calls.every(({ text }) => /前日変更/.test(text) && !/時刻ちょうど|遅延イベント|有効化前/.test(text)));
  await run(send);
  assert.equal(calls.length, 2);
  await prepare(cutoff + TOKYO_DAY_MS);
  await run(send, cutoff + TOKYO_DAY_MS);
  assert.equal(calls.length, 4);
  assert.ok(calls.slice(2).every(({ text }) => /時刻ちょうど/.test(text) && /遅延イベント/.test(text) && /処理中の変更/.test(text)));
  await prepare(cutoff + 2 * TOKYO_DAY_MS);
  await run(send, cutoff + 2 * TOKYO_DAY_MS);
  assert.equal(calls.length, 4);
});

test("per-category recipients receive scoped details once, and an unlinked assignee is skipped", async () => {
  const { owner, staff } = await seed();
  await projectLineSettings(db, project.id, "owner", { insertion: [], attendance: { stage_combat: ["staff:combat"], japanese_dance: ["owner"] } });
  const event = (id, categories) => recorded(id, cutoff - 5, cutoff - 5, {
    kind: "attendance", after: { status: "absent", from: "", until: "" }, participantName: id,
    rehearsals: [{ id, start: cutoff + 28 * TOKYO_DAY_MS, end: null, categories }],
  });
  const combat = { id: "stage_combat", label: "殺陣" };
  const dance = { id: "japanese_dance", label: "日本舞踊" };
  await event("両方", [combat, dance]);
  await event("日舞のみ", [dance]);
  await recorded("折込停止中", cutoff - 2, cutoff - 2);
  await prepare();
  const calls = [];
  const result = await run(async (payload) => { calls.push(payload); });
  assert.equal(result.skipped, 1);
  assert.equal(calls.length, 2);
  assert.match(calls.find(({ lineUserId }) => lineUserId === owner).text, /日舞のみ/);
  assert.doesNotMatch(calls.find(({ lineUserId }) => lineUserId === owner).text, /殺陣|折込停止中/);
  assert.match(calls.find(({ lineUserId }) => lineUserId === staff).text, /殺陣/);
  assert.doesNotMatch(calls.find(({ lineUserId }) => lineUserId === staff).text, /日本舞踊|日舞のみ/);
});

test("only transient failures retry, using the original LINE key, and loss of eligibility cancels pending retry", async () => {
  const { owner, staff } = await seed();
  await recorded("初回", cutoff - 1, cutoff - 1);
  await prepare();
  const keys = [];
  const send = async (payload) => {
    if (payload.lineUserId !== staff) return;
    keys.push(payload.retryKey);
    if (keys.length === 1) throw new LineMessagingError("line_server_error", 503, 500);
  };
  assert.deepEqual(await run(send), { accepted: 1, retry: 1 });
  const calls = [];
  await run(async (payload) => { calls.push(payload.lineUserId); await send(payload); }, cutoff + 600_000);
  assert.deepEqual(calls, [staff]);
  assert.equal(keys[0], keys[1]);
  await recorded("翌日", cutoff + 1, cutoff + 1);
  await prepare(cutoff + TOKYO_DAY_MS);
  const next = cutoff + TOKYO_DAY_MS;
  await run(async ({ lineUserId }) => {
    if (lineUserId === owner) throw new LineMessagingError("line_request_rejected", 502, 400);
    throw new LineMessagingError("line_network_error", 502);
  }, next);
  await projectLineSettings(db, project.id, "owner", { insertion: ["owner"], attendance: {} });
  await project.update({ memberUids: ["owner", "unlinked"] });
  assert.deepEqual(await run(async () => assert.fail("must never send"), next + 600_000), { skipped_after_attempt: 1 });
});

test("recovers an expired claim after API acceptance using the persisted idempotency key", async () => {
  const { owner } = await seed();
  await projectLineSettings(db, project.id, "owner", { insertion: ["owner"], attendance: {} });
  await recorded("復旧", cutoff - 1, cutoff - 1);
  await prepare();
  const [delivery] = (await db.collection(CHANGE_DELIVERIES).get()).docs;
  let acceptedPayload;
  await assert.doesNotReject(async () => {
    const result = await run(async (payload) => {
      acceptedPayload = payload;
      assert.equal(payload.lineUserId, owner);
      // Model termination after external acceptance and before its Firestore receipt.
      await delivery.ref.update({ lease: "abandoned-worker", nextAttemptAt: stamp(cutoff + 120_000) });
    });
    assert.equal(result.unchanged, 1);
  });
  const keys = [];
  await run((payload) => {
    assert.deepEqual(payload, acceptedPayload);
    return sendLinePushTextMessage({ ...payload, accessToken: "mock", fetchImpl: async (_, init) => {
      keys.push(init.headers["X-Line-Retry-Key"]);
      return new Response(null, { status: 409 });
    } });
  }, cutoff + 120_000);
  assert.deepEqual(keys, [delivery.get("retryKey")]);
  assert.equal((await delivery.ref.get()).get("status"), "accepted");
  await run(async () => assert.fail("accepted jobs must not retry"), cutoff + 600_000);
});

test("reverse ingestion and a duplicate trigger produce one net insertion push and no reverted attendance push", async () => {
  const { owner } = await seed();
  await projectLineSettings(db, project.id, "owner", { insertion: ["owner"], attendance: { acting: ["owner"] } });
  const input = { db, activation, kind: "insertion", projectId: project.id, targetId: "same-insertion" };
  const last = { ...input, eventId: "last", occurredAt: stamp(cutoff - 1), before: insert(150), after: insert(200) };
  await recordProjectLineChange(last);
  await recordProjectLineChange({ ...input, eventId: "first", occurredAt: stamp(cutoff - 2), before: insert(100), after: insert(150) });
  await recordProjectLineChange(last);
  const captured = (await db.collection(CHANGE_EVENTS).get()).docs;
  assert.equal(captured.length, 2);
  for (const event of captured) {
    await event.ref.update({ recordedAt: stamp(event.get("eventId") === "last" ? cutoff - 40 : cutoff - 20) });
  }
  const absent = { status: "absent", from: "", until: "" };
  const attending = { status: "attending", from: "13:00", until: "15:00" };
  const start = Date.parse("2026-12-20T13:00:00+09:00");
  const participation = {
    kind: "attendance", targetId: "same-attendance", participantName: "出演者",
    rehearsals: [{ id: "acting-session", start, end: start + 7_200_000, categories: [{ id: "acting", label: "芝居" }] }],
  };
  await recorded("attendance-later", cutoff - 1, cutoff - 40, { ...participation, before: absent, after: attending });
  await recorded("attendance-earlier", cutoff - 2, cutoff - 20, { ...participation, before: attending, after: absent });
  await prepare();
  const calls = [];
  await run(async (payload) => { calls.push(payload); });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].lineUserId, owner);
  assert.match(calls[0].text, /100部 → 200部/);
  assert.doesNotMatch(calls[0].text, /150部|出演者|稽古出欠/);
  assert.equal((await db.collection(CHANGE_DELIVERIES).get()).size, 1);
});

test("older attendance context is quarantined without using today's category or another project's people", async () => {
  const { owner, staff } = await seed();
  await projectLineSettings(db, project.id, "owner", {
    insertion: [], attendance: { stage_combat: ["staff:combat"], japanese_dance: ["owner"] },
  });
  const future = latestTokyoCutoff(Date.now()) + 14 * TOKYO_DAY_MS - 5 * 3_600_000;
  const date = new Date(future + 9 * 3_600_000).toISOString().slice(0, 10);
  const performer = { active: true, attendanceTarget: true, rehearsalParticipationTypes: ["japanese_dance"] };
  const participantId = "same-id";
  const targetId = `${date}_${participantId}`;
  await project.collection("people").doc(participantId).set({ ...performer, displayName: "公演Aの参加者" });
  await project.collection("rehearsals").doc("same-rehearsal").set({
    startAt: stamp(future), endAt: stamp(future + 3_600_000), type: "japanese_dance",
  });
  await db.doc("projects/project-b").set({ title: "他公演", memberUids: ["owner"] });
  await db.doc("projects/project-b/members/owner").set({ role: "owner" });
  await db.doc("projects/project-b/people/same-id").set({ ...performer, displayName: "他公演の秘密の名前" });
  await db.doc("projects/project-b/rehearsals/same-rehearsal").set({
    startAt: stamp(future), endAt: stamp(future + 3_600_000), type: "japanese_dance",
  });
  const old = Date.now() - 56 * 60_000;
  await recordProjectLineChange({
    db, activation: old - 1, eventId: "older-attendance", projectId: project.id, targetId,
    occurredAt: stamp(old), kind: "attendance",
    before: { date, participantId, status: "absent" },
    after: { date, participantId, status: "attending", availableFrom: "13:00", availableUntil: "15:00", publicNote: "非送信" },
  });
  const [event] = (await db.collection(CHANGE_EVENTS).get()).docs;
  assert.equal(event.get("contextUnavailable"), true);
  assert.equal(event.get("participantName"), "");
  assert.deepEqual(event.get("rehearsals"), []);
  assert.doesNotMatch(JSON.stringify(event.data()), /他公演|非送信/);
  await event.ref.update({ occurredAt: stamp(cutoff - 1), recordedAt: stamp(cutoff - 1) });
  const combat = { id: "stage_combat", label: "殺陣" };
  await recorded("以前の状態", cutoff - 5, cutoff - 5, {
    targetId, kind: "attendance", participantName: "公演Aの参加者",
    before: { status: "attending", from: "13:00", until: "15:00" }, after: { status: "absent", from: "", until: "" },
    rehearsals: [{ id: "same-rehearsal", start: future, end: future + 3_600_000, categories: [combat] }],
  });
  await recorded("別の回答", cutoff - 6, cutoff - 6, {
    kind: "attendance", participantName: "同じ公演の対象者", after: { status: "absent", from: "", until: "" },
    rehearsals: [{ id: "another", start: future, end: null, categories: [combat] }],
  });
  assert.equal((await prepare()).unresolvedAttendanceEvents, 1);
  const calls = [];
  await run(async (payload) => { calls.push(payload); });
  assert.deepEqual(calls.map(({ lineUserId }) => lineUserId), [staff]);
  assert.notEqual(staff, owner);
  assert.match(calls[0].text, /同じ公演の対象者/);
  assert.doesNotMatch(calls[0].text, /公演Aの参加者|他公演|日本舞踊|非送信/);
});

test("a scheduler outage longer than 30 days preserves pending work and terminal TTL deletion cannot replay a batch", async () => {
  const { owner } = await seed();
  await projectLineSettings(db, project.id, "owner", { insertion: ["owner"], attendance: {} });
  await recorded("停止前", cutoff - 1, cutoff - 1);
  await recorded("停止中", cutoff + 8 * TOKYO_DAY_MS - 1, cutoff + 8 * TOKYO_DAY_MS - 1);
  const resumed = cutoff + 35 * TOKYO_DAY_MS;
  const events = db.collection(CHANGE_EVENTS);
  const deliveries = db.collection(CHANGE_DELIVERIES);
  const batches = db.collection(CHANGE_BATCHES);
  const cursor = db.doc("projectLineChangeControl/daily");
  const early = events.doc("seed-停止前");
  const late = events.doc("seed-停止中");
  assert.equal((await early.get()).get("expiresAt"), undefined);
  assert.equal((await late.get()).get("expiresAt"), undefined);
  await prepare(resumed);
  assert.equal((await cursor.get()).get("lastCutoff"), cutoff + 6 * TOKYO_DAY_MS);
  assert.equal((await early.get()).get("expiresAt").toMillis(), resumed + 30 * TOKYO_DAY_MS);
  assert.equal((await late.get()).get("expiresAt"), undefined);
  await prepare(resumed);
  assert.equal((await late.get()).get("expiresAt").toMillis(), resumed + 30 * TOKYO_DAY_MS);
  const jobs = (await deliveries.get()).docs;
  assert.equal(jobs.length, 2);
  assert.ok(jobs.every((job) => job.get("expiresAt") === undefined));
  const calls = [];
  await run(async (payload) => { calls.push(payload); }, resumed);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(({ lineUserId }) => lineUserId === owner));
  assert.ok((await deliveries.get()).docs.every((doc) => doc.get("expiresAt").toMillis() === resumed + 30 * TOKYO_DAY_MS));
  assert.ok((await batches.get()).docs.every((doc) => doc.get("expiresAt") === undefined));
  // Simulate TTL deleting terminal documents independently and replaying a
  // window whose cursor write was interrupted.
  await early.delete();
  for (const job of jobs) await job.ref.delete();
  await cursor.delete();
  await prepare(resumed + 31 * TOKYO_DAY_MS);
  await prepare(resumed + 31 * TOKYO_DAY_MS);
  await run(async () => assert.fail("completed batches must not be recreated"), resumed + 31 * TOKYO_DAY_MS);
  assert.equal((await deliveries.get()).size, 0);
  assert.equal((await batches.get()).size, 2);
  assert.equal((await events.get()).size, 1);
});

test("four attempts preserve the original LINE payload, and a retry past 24 hours never sends", async () => {
  const { owner } = await seed();
  await projectLineSettings(db, project.id, "owner", { insertion: ["owner"], attendance: {} });
  await recorded("再送上限", cutoff - 1, cutoff - 1);
  await prepare();
  const deliveries = db.collection(CHANGE_DELIVERIES);
  const [job] = (await deliveries.get()).docs;
  const requests = [];
  const unavailable = async (payload) => {
    requests.push(payload);
    throw new LineMessagingError("line_server_error", 503, 500);
  };
  for (const minutes of [0, 10, 40, 100, 160]) {
    await run(unavailable, cutoff + minutes * 60_000);
    if (minutes < 100) assert.equal((await job.ref.get()).get("expiresAt"), undefined);
  }
  assert.equal(requests.length, 4);
  assert.ok(requests.every(({ lineUserId }) => lineUserId === owner));
  assert.deepEqual(requests, Array(4).fill(requests[0]));
  assert.equal((await job.ref.get()).get("attempts"), 4);
  assert.equal((await job.ref.get()).get("status"), "failed_unconfirmed");
  assert.ok((await job.ref.get()).get("expiresAt"));

  await recorded("期限切れ", cutoff + 1, cutoff + 1);
  const next = cutoff + TOKYO_DAY_MS;
  await prepare(next);
  await run(unavailable, next);
  const second = (await deliveries.get()).docs.find((doc) => doc.id !== job.id);
  const result = await run(async () => assert.fail("expired retry key must not send"), next + TOKYO_DAY_MS + 1);
  assert.equal(result.unchanged, 1);
  assert.equal((await second.ref.get()).get("attempts"), 1);
  assert.equal((await second.ref.get()).get("errorCode"), "expired_or_exhausted");
  assert.equal((await second.ref.get()).get("status"), "failed_unconfirmed");
});

test("relinking to a different LINE destination suppresses a previously attempted delivery", async () => {
  const { owner } = await seed();
  await projectLineSettings(db, project.id, "owner", { insertion: ["owner"], attendance: {} });
  await recorded("送信先変更", cutoff - 1, cutoff - 1);
  await prepare();
  const [job] = (await db.collection(CHANGE_DELIVERIES).get()).docs;
  await run(async ({ lineUserId }) => {
    assert.equal(lineUserId, owner);
    throw new LineMessagingError("line_network_error", 502);
  });
  const newAddress = await addMember("owner", "owner", "c");
  assert.notEqual(newAddress, owner);
  const result = await run(async () => assert.fail("retry cannot use a new destination"), cutoff + 10 * 60_000);
  assert.equal(result.skipped_after_attempt, 1);
  assert.equal((await job.ref.get()).get("attempts"), 1);
});
