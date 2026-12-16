import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildExternalPerformanceValues, EMPTY_EXTERNAL_PERFORMANCE_INPUT, EMPTY_INSERTION_INPUT,
  externalPerformanceToInput, insertionWorkersMissing,
} from "../lib/external-performances.ts";
import { DEFAULT_INSERTION_SHIPPING } from "../lib/insertion-shipping.ts";
import { insertionPlan, insertionPlanMessage, insertionPlanPeriod, insertionReminderKey } from "../lib/insertion-plans.ts";
import { insertionValues } from "../lib/server/project-line-change-events.ts";
import { summarizeProjectLineChanges } from "../lib/server/project-line-change-summary.ts";

const sunday = "2026-12-27";
const base = { ...EMPTY_EXTERNAL_PERFORMANCE_INPUT, organizationName: "劇団", performanceName: "公演" };
const insertion = (extra = {}) => ({ ...EMPTY_INSERTION_INPUT, status: "confirmed", insertionDate: "2026-12-30", ...extra });
const save = (extra) => buildExternalPerformanceValues({ ...base, insertion: insertion(extra) });
const plan = (id, extra, day = sunday, prior = new Set()) => insertionPlan(id, save(extra), day, prior);

test("worker input is optional, trimmed, round trips multiple names and updates the 20:00 digest", () => {
  const saved = save({ workers: " 田中、西村 " });
  assert.equal(externalPerformanceToInput(saved).insertion.workers, "田中、西村");
  assert.equal(insertionValues(saved).workers, "田中、西村");
  const original = insertionValues(save({}));
  const { workers: omitted, ...legacy } = original;
  assert.equal(omitted, "");
  const next = insertionValues(saved);
  const event = { eventId: "w1", kind: "insertion", targetId: "row", occurredAt: { seconds: 0, nanoseconds: 0 } };
  assert.equal(summarizeProjectLineChanges([{ ...event, before: legacy, after: next }])[0].change, "作業者：未設定 → 田中、西村");
  assert.equal(summarizeProjectLineChanges([{ ...event, before: next, after: original }])[0].change, "作業者：田中、西村 → 未設定");
  assert.equal(insertionWorkersMissing(save({ workers: "  " }).insertion), true);
  assert.equal(insertionWorkersMissing(save({}).insertion), true);
  assert.equal(insertionWorkersMissing(save({ status: "completed" }).insertion), false);
  assert.equal(insertionWorkersMissing(save({ status: "cancelled" }).insertion), false);
  for (const method of ["postal", "without_work"]) {
    assert.equal(save({ method, workers: "田中" }).insertion.workers, undefined);
    assert.equal(insertionWorkersMissing(save({ method }).insertion), false);
  }
});

test("Sunday's next Monday–Sunday interval crosses the New Year and groups each case once", () => {
  assert.deepEqual(insertionPlanPeriod(sunday), ["2026-12-28", "2027-01-03"]);
  assert.equal(insertionPlanPeriod("2026-12-28"), undefined);
  const staffed = plan("with", { workers: "田中、西村" });
  const missing = plan("empty", { insertionDate: "2027-01-03", quantity: "200" });
  const withoutWork = plan("without", { method: "without_work", insertionDate: "2026-12-28" });
  const postal = plan("postal", { method: "postal", insertionDate: "2027-01-02", shipping: {
    ...DEFAULT_INSERTION_SHIPPING, arrivalMode: "auto", arrivalWindow: "morning",
  } });
  assert.equal(postal.deadline, "2026-12-29");
  assert.equal(staffed.weekly && staffed.reminder, true);
  assert.equal(missing.weekly && !missing.reminder, true);
  assert.equal(plan("outside", { insertionDate: "2027-01-04" }), null);
  const text = insertionPlanMessage("公演A", "https://example.test", sunday, [staffed, missing, postal, withoutWork]);
  assert.match(text, /直前リマインドも含みます[\s\S]*対象：4件[\s\S]*明日[\s\S]*発送期限[\s\S]*午前中（仮設定）[\s\S]*3日後[\s\S]*田中、西村[\s\S]*作業者未設定/);
  assert.equal((text.match(/■ /g) ?? []).length, 4);
  assert.equal((text.match(/作業者未設定/g) ?? []).length, 1);
});

test("late creation and date changes get the next 20:00 slot unless already reminded for that deadline", () => {
  const first = plan("carry", { workers: "田中" });
  const receipts = new Set([insertionReminderKey(first)]);
  assert.equal(plan("carry", {}, "2026-12-28", receipts), null);
  assert.equal(plan("carry", {}, "2026-12-28").rank, 2);
  assert.equal(plan("changed", { insertionDate: "2026-12-29" }, sunday, receipts).rank, 2);
  const last = plan("carry", { method: "without_work" }, "2026-12-29");
  assert.equal(last.rank, 1);
  assert.equal(plan("carry", { method: "without_work" }, "2026-12-30", new Set([insertionReminderKey(last)])), null);
  assert.equal(plan("late", {}, "2026-12-30").rank, 0);
  assert.equal(plan("overdue", {}, "2026-12-31"), null);
});

test("completed, cancelled, shipped and legacy preview-only cases are excluded", () => {
  for (const status of ["completed", "cancelled"]) assert.equal(plan(status, { status }), null);
  const postal = { method: "postal", insertionDate: "2027-01-03", shipping: {
    ...DEFAULT_INSERTION_SHIPPING, arrivalMode: "manual", arrivalDate: "2027-01-03", shippedDate: sunday,
  } };
  assert.equal(save(postal).insertion.status, "completed");
  assert.equal(save({ ...postal, status: "cancelled" }).insertion.status, "cancelled");
  assert.equal(plan("shipped", postal), null);
  const legacy = { ...base, insertion: { method: "postal", status: "confirmed", dateTimeText: "2027-01-02" } };
  assert.equal(insertionPlan("legacy", legacy, sunday, new Set()), null);
});

test("arrival confirmation, reopening and reload preserve delivery settings and manual override", () => {
  const initial = save({ method: "postal", shipping: { ...DEFAULT_INSERTION_SHIPPING, arrivalWindow: "morning", overrideDate: sunday } });
  assert.equal(initial.insertion.shipping.arrivalDate, "2026-12-30");
  assert.equal(initial.insertion.shipping.arrivalMode, "auto");
  const shipping = { ...initial.insertion.shipping, arrivalMode: "manual" };
  const keep = save({ method: "postal", insertionDate: "2027-01-04", shipping });
  assert.equal(externalPerformanceToInput(keep).insertion.shipping.arrivalMode, "manual");
  assert.equal(keep.insertion.shipping.arrivalDate, "2026-12-30");
  const reopened = save({ method: "postal", insertionDate: "2027-01-04", shipping: { ...shipping, arrivalMode: "auto" } });
  assert.equal(reopened.insertion.shipping.arrivalDate, "2027-01-04");
  assert.equal(reopened.insertion.shipping.overrideDate, sunday);
  assert.equal(reopened.insertion.shipping.arrivalWindow, "morning");
});
