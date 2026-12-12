import assert from "node:assert/strict";
import { test } from "node:test";
import { Timestamp } from "firebase-admin/firestore";
import {
  attendanceValues, insertionValues, latestTokyoCutoff, projectLineActivation, rehearsalCategory,
  rehearsalContext, scopeAttendanceRehearsals,
} from "../lib/server/project-line-change-events.ts";
import { buildProjectLineText, summarizeProjectLineChanges } from "../lib/server/project-line-change-summary.ts";
import { parseProjectLineSettings, resolveProjectLineRecipients, selectedProjectLineUids } from "../lib/server/project-line-settings.ts";
import { defaultProjectLineSettings } from "../lib/project-line-settings.ts";
import { projectLineRetryable } from "../lib/server/project-line-change-delivery.ts";
import { sendLinePushTextMessage } from "../lib/server/line-messaging.ts";

const at = (value) => Timestamp.fromDate(new Date(value));
const A = insertionValues({ organizationName: "劇団", insertion: { quantity: 100 } });
const B = { ...A, quantity: "150部" };
const C = { ...A, quantity: "200部" };
const event = (eventId, before, after, extra = {}) => ({
  eventId, projectId: "p", targetId: "record", kind: "insertion",
  occurredAt: Timestamp.fromMillis(Number(eventId)),
  before, after, participantName: "", rehearsals: [], ...extra,
});
const future = {
  startAt: at("2026-12-20T13:00:00+09:00"), endAt: at("2026-12-20T15:00:00+09:00"), type: "stage_combat",
};

test("20:00 JST falls on the 11:00 UTC boundary, including exactly at the boundary", () => {
  const boundary = Date.parse("2026-12-12T20:00:00+09:00");
  assert.equal(latestTokyoCutoff(boundary - 1), boundary - 86_400_000);
  assert.equal(latestTokyoCutoff(boundary), boundary);
  assert.equal(latestTokyoCutoff(boundary + 1), boundary);
  assert.equal(projectLineActivation(""), null);
  assert.throws(() => projectLineActivation("2026-12-12"));
});

test("insertion excludes metadata, records status/placement changes and masks contact and memo values", () => {
  const base = { organizationName: "劇団", performanceName: "公演", venue: "会場", insertion: { quantity: 100, note: "秘密", postalAddress: "住所" } };
  assert.deepEqual(insertionValues(base), insertionValues({ ...base, updatedAt: 1, revision: 9 }));
  assert.notEqual(insertionValues(base).note, "秘密");
  assert.notEqual(insertionValues(base).address, "住所");
  assert.notEqual(insertionValues({ ...base, insertion: { ...base.insertion, status: "completed" } }).status, insertionValues(base).status);
});

test("insertion creates, deletes, and collapses an unordered sequence to first-before / last-after", () => {
  assert.match(summarizeProjectLineChanges([event("1", null, A)])[0].heading, /新規登録/);
  assert.match(summarizeProjectLineChanges([event("1", A, null)])[0].heading, /削除/);
  const rows = summarizeProjectLineChanges([event("2", B, C), event("1", A, B)]);
  assert.match(rows[0].change, /100部 → 200部/);
  assert.deepEqual(summarizeProjectLineChanges([event("1", A, B), event("2", B, A)]), []);
  assert.deepEqual(summarizeProjectLineChanges([event("1", null, B), event("2", B, null)]), []);
});

test("attendance uses the original time and participant scope, with one or several rehearsal categories", () => {
  const happened = future.endAt.toMillis() - 1;
  assert.ok(rehearsalContext("r", future, happened));
  assert.equal(rehearsalContext("r", future, happened + 1), null);
  const several = rehearsalContext("r", { ...future, categoryIds: ["stage_combat", "japanese_dance"] }, happened);
  const person = { id: "a", active: true, attendanceTarget: true, rehearsalParticipationTypes: ["stage_combat"] };
  assert.deepEqual(scopeAttendanceRehearsals(person, [several], [], [])[0].categories.map(({ id }) => id), ["stage_combat"]);
  assert.equal(scopeAttendanceRehearsals(person, [several], [], [{ members: [{ personId: "a" }] }])[0].categories.length, 2);
  assert.equal(rehearsalCategory({ type: "other", customType: " 歌唱 " }).id, rehearsalCategory({ type: "other", customType: "歌唱" }).id);
  assert.notEqual(rehearsalCategory({ type: "other", customType: "歌唱" }).id, rehearsalCategory({ type: "other", customType: "ダンス" }).id);
  const custom = rehearsalContext("s", { ...future, type: "other", customType: "歌唱" }, happened);
  assert.equal(scopeAttendanceRehearsals(person, [custom], [], [])[0].categories[0].label, "歌唱");
});

test("attendance reports registration, late arrival/early departure and cancellation, excluding private information", () => {
  const context = rehearsalContext("r", future, future.startAt.toMillis() - 30 * 86_400_000);
  const extra = { kind: "attendance", rehearsals: [context], participantName: "田中" };
  const attending = attendanceValues({ status: "attending", availableFrom: "13:30", availableUntil: "14:45", publicNote: "秘密の理由" });
  const rows = summarizeProjectLineChanges([event("1", null, attending, extra)]);
  assert.match(rows[0].change, /田中さん：未回答 →.*遅刻 13:30から・早退 14:45まで/);
  assert.doesNotMatch(rows[0].change, /秘密/);
  const noEnd = { ...extra, rehearsals: [{ ...context, end: null }] };
  assert.match(summarizeProjectLineChanges([event("1", null, attending, noEnd)])[0].change, /参加可能 13:30〜14:45/);
  assert.match(summarizeProjectLineChanges([event("2", attending, null, extra)])[0].change, /→ 未回答/);
  const absent = attendanceValues({ status: "absent", publicNote: "秘密" });
  assert.deepEqual(summarizeProjectLineChanges([event("1", attending, absent, extra), event("2", absent, attending, extra)]), []);
  assert.match(summarizeProjectLineChanges([event("1", absent, attendanceValues({ status: "tentative" }), extra)])[0].change, /不参加 → 未定/);
});

test("reverse-arriving attending to absent to attending changes produce no attendance summary", () => {
  const rehearsal = rehearsalContext("r", future, future.startAt.toMillis() - 1);
  const extra = { kind: "attendance", rehearsals: [rehearsal], participantName: "田中" };
  const attending = attendanceValues({ status: "attending", availableFrom: "13:00", availableUntil: "15:00" });
  const absent = attendanceValues({ status: "absent" });
  assert.deepEqual(summarizeProjectLineChanges([
    event("2", absent, attending, extra),
    event("1", attending, absent, extra),
  ]), []);
});

test("role IDs survive renames, reflect current membership, deduplicate, and preserve explicit empty choices", () => {
  const project = { memberUids: ["owner", "both", "dance", "inactive"], staff: [
    { id: "p", role: "制作", members: [{ personId: "both" }] },
    { id: "d", role: "演出", members: [{ personId: "both" }] },
    { id: "s", role: "殺陣師", members: [{ personId: "both" }, { personId: "inactive" }] },
    { id: "j", role: "日舞指導", members: [{ personId: "dance" }] },
  ] };
  const members = new Map(project.memberUids.map((uid) => [uid, { role: uid === "owner" ? "owner" : "viewer" }]));
  const people = new Map(project.memberUids.map((uid) => [uid, { active: uid !== "inactive", linkedUserUid: uid }]));
  const roles = resolveProjectLineRecipients(project, members, people);
  assert.deepEqual([...selectedProjectLineUids(roles, defaultProjectLineSettings(), "new_category")], ["owner", "both"]);
  const settings = parseProjectLineSettings({ insertion: [], attendance: { stage_combat: ["staff:s"], japanese_dance: ["staff:j"] } });
  assert.deepEqual([...selectedProjectLineUids(roles, settings, "stage_combat")], ["both"]);
  assert.deepEqual([...selectedProjectLineUids(roles, settings, "japanese_dance")], ["dance"]);
  assert.equal(selectedProjectLineUids(roles, settings, null).size, 0);
  project.staff[3].role = "日本舞踊指導";
  assert.deepEqual([...selectedProjectLineUids(resolveProjectLineRecipients(project, members, people), settings, "japanese_dance")], ["dance"]);
  project.memberUids = project.memberUids.filter((uid) => uid !== "dance");
  assert.equal(selectedProjectLineUids(resolveProjectLineRecipients(project, members, people), settings, "japanese_dance").size, 0);
});

test("LINE retries transient errors and accepts a 409 acknowledgement with the same key", async () => {
  const payload = { lineUserId: "test", text: "テスト", accessToken: "mock", retryKey: "00000000-0000-4000-8000-000000000001" };
  await sendLinePushTextMessage({ ...payload, fetchImpl: async (_, init) => {
    assert.equal(init.headers["X-Line-Retry-Key"], payload.retryKey);
    return new Response(null, { status: 409 });
  } });
  await assert.rejects(sendLinePushTextMessage({ ...payload, fetchImpl: async () =>
    Response.json({ message: "You have reached your monthly limit." }, { status: 429 }) }),
  (error) => error.monthlyLimit && !projectLineRetryable(error));
  await assert.rejects(sendLinePushTextMessage({ ...payload, fetchImpl: async () =>
    Response.json({ message: "Try again later." }, { status: 429 }) }),
  (error) => projectLineRetryable(error));
});

test("message stays under the limit with an explicit omitted count and details link", () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ category: null, group: String(i), heading: "変更", change: "日".repeat(500) }));
  const text = buildProjectLineText("公演", "insertion", rows, "https://example.test/");
  assert.ok(text.length < 5000);
  assert.match(text, /変更：100件/);
  assert.match(text, /ほか\d+件/);
  assert.ok(text.endsWith("https://example.test/"));
});
