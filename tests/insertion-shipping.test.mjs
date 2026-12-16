import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ARRIVAL_WINDOW_OPTIONS, DEFAULT_INSERTION_SHIPPING, arrivalWindowLabel, effectivePostalShipping,
  formatInsertionArrival, getInsertionDate, shippingDeadline, shippingAlertRank, shippingAlertMessage, validateInsertionShipping,
} from "../lib/insertion-shipping.ts";
import { EMPTY_EXTERNAL_PERFORMANCE_INPUT, EMPTY_INSERTION_INPUT, buildExternalPerformanceValues } from "../lib/external-performances.ts";
import { getTokyoDateString } from "../lib/task-view.ts";
import { parseShippingSettings, shippingAlertCandidate } from "../lib/server/insertion-shipping-alert.ts";
import { Timestamp } from "firebase-admin/firestore";
import { insertionValues } from "../lib/server/project-line-change-events.ts";
import { summarizeProjectLineChanges } from "../lib/server/project-line-change-summary.ts";

const shipping = { ...DEFAULT_INSERTION_SHIPPING, arrivalDate: "2027-01-03" };

test("shipping deadline uses calendar days across month, year and leap day", () => {
  assert.equal(shippingDeadline(shipping), "2026-12-30");
  assert.equal(shippingDeadline({ ...shipping, arrivalDate: "2028-03-04" }), "2028-02-29");
  assert.equal(shippingDeadline({ ...shipping, arrivalDate: "2027-03-04" }), "2027-02-28");
  assert.equal(shippingDeadline({ ...shipping, overrideDate: "2027-01-02" }), "2027-01-02");
  assert.throws(() => validateInsertionShipping({ ...shipping, overrideDate: "2027-01-04" }));
  assert.throws(() => validateInsertionShipping({ ...shipping, arrivalDate: "2027-02-29" }));
  assert.throws(() => validateInsertionShipping({ ...shipping, transitDays: -1 }));
  assert.throws(() => validateInsertionShipping({ ...shipping, bufferDays: 1.5 }));
});

test("legacy notes survive edits and marking postal insertion shipped also completes it", () => {
  const base = { ...EMPTY_EXTERNAL_PERFORMANCE_INPUT, organizationName: "団体", performanceName: "公演" };
  const insertion = { ...EMPTY_INSERTION_INPUT, method: "postal", postalArrivalText: "12月ごろ・午前", status: "confirmed" };
  assert.equal(buildExternalPerformanceValues({ ...base, insertion }).insertion.shipping, undefined);
  for (const shippedDate of ["2026-12-26", ""]) {
    const saved = buildExternalPerformanceValues({ ...base, insertion: { ...insertion, shipping: { ...shipping, shippedDate } } }).insertion;
    assert.equal(saved.shipping.shippedDate, shippedDate);
    assert.equal(saved.postalArrivalText, insertion.postalArrivalText);
    assert.equal(saved.status, shippedDate ? "completed" : "confirmed");
  }
});

const performance = { ...EMPTY_EXTERNAL_PERFORMANCE_INPUT, organizationName: "団体", performanceName: "公演" };
const postal = { ...EMPTY_INSERTION_INPUT, method: "postal" };

test("auto arrival follows postal insertion dates, including adding and clearing a date", () => {
  assert.equal(shippingDeadline(effectivePostalShipping(postal)), "");
  const withDate = { ...postal, insertionDate: "2027-03-07" };
  const saved = buildExternalPerformanceValues({ ...performance, insertion: withDate }).insertion;
  assert.equal(saved.shipping.arrivalMode, "auto");
  assert.equal(saved.shipping.arrivalDate, "2027-03-07");
  assert.equal(shippingDeadline(saved.shipping), "2027-03-03");
  assert.equal(shippingDeadline(effectivePostalShipping({ ...saved, insertionDate: "2027-03-10" })), "2027-03-06");
  assert.equal(shippingDeadline(effectivePostalShipping({ ...saved, insertionDate: "", dateTimeText: "2027-03-07" })), "");
  assert.equal(shippingDeadline(effectivePostalShipping({ ...saved, method: "with_work" })), "");
  assert.throws(() => buildExternalPerformanceValues({ ...performance, insertion: { ...postal, insertionDate: "2027-02-29" } }));
});

test("legacy manual arrival and manual deadline survive edits and a dormant shipping method", () => {
  const input = { ...postal, insertionDate: "2027-03-07", postalArrivalText: "旧補足",
    shipping: { ...DEFAULT_INSERTION_SHIPPING, arrivalDate: "2027-03-07", overrideDate: "2027-03-05" } };
  const changed = { ...input, insertionDate: "2027-03-10", method: "without_work" };
  const switched = buildExternalPerformanceValues({ ...performance, insertion: changed }).insertion;
  assert.equal(switched.postalArrivalText, "旧補足");
  const restored = effectivePostalShipping({ ...switched, method: "postal" });
  assert.equal(restored.arrivalMode, "manual");
  assert.equal(restored.arrivalDate, "2027-03-07");
  assert.equal(shippingDeadline(restored), "2027-03-05");
  const reenabled = effectivePostalShipping({ ...changed, method: "postal", shipping: { ...restored, arrivalMode: "auto" } });
  assert.equal(reenabled.arrivalDate, "2027-03-10");
  assert.equal(shippingDeadline(reenabled), "2027-03-05");
  assert.equal(validateInsertionShipping({ ...reenabled, arrivalDate: "" }).overrideDate, "2027-03-05");
});

test("arrival window options, free-form validation and calendar-day deadline use the same saved data", () => {
  assert.deepEqual(ARRIVAL_WINDOW_OPTIONS.map(({ label }) => label),
    ["時間指定なし", "午前中", "14:00〜16:00", "16:00〜18:00", "18:00〜20:00", "19:00〜21:00", "自由入力"]);
  const base = effectivePostalShipping({ ...postal, insertionDate: "2027-03-07" });
  assert.equal(base.arrivalWindow, "none");
  for (const { value, label } of ARRIVAL_WINDOW_OPTIONS) {
    const saved = validateInsertionShipping({ ...base, arrivalWindow: value, arrivalWindowText: " 15時まで " });
    assert.equal(saved.arrivalWindow, value);
    assert.equal(arrivalWindowLabel(saved), value === "none" ? "" : value === "custom" ? "15時まで" : label);
    assert.equal(shippingDeadline(saved), "2027-03-03");
    if (value !== "custom") assert.equal(saved.arrivalWindowText, undefined);
  }
  assert.throws(() => validateInsertionShipping({ ...base, arrivalWindow: "custom", arrivalWindowText: "　 " }));
  assert.throws(() => validateInsertionShipping({ ...base, arrivalWindow: "custom", arrivalWindowText: "時".repeat(101) }));
  assert.match(formatInsertionArrival({ ...base, arrivalWindow: "morning" }), /午前中$/);
  assert.equal(shippingDeadline({ ...base, transitDays: 2, bufferDays: 2 }), "2027-03-03");
  assert.equal(shippingDeadline({ ...base, transitDays: 2, bufferDays: 0 }), "2027-03-05");
});

test("legacy date inference can preview without enrolling old records in shipping alerts", () => {
  assert.equal(getInsertionDate({ dateTimeText: "2027年3月7日" }), "2027-03-07");
  assert.equal(getInsertionDate({ dateTimeText: "3/7 17時頃" }), "");
  const legacy = { ...postal, insertionDate: undefined, dateTimeText: "2027-03-07", postalArrivalText: "11/20 午前指定",
    shipping: { ...DEFAULT_INSERTION_SHIPPING }, status: "confirmed" };
  assert.equal(shippingDeadline(effectivePostalShipping(legacy)), "2027-03-03");
  const candidate = (insertion, endDate = "") =>
    shippingAlertCandidate("row", { ...performance, endDate, insertion }, "2027-03-03", 1);
  assert.equal(candidate(legacy), null);
  const saved = buildExternalPerformanceValues({ ...performance, insertion: {
    ...legacy, shipping: { ...legacy.shipping, arrivalWindow: "morning" },
  } }).insertion;
  assert.equal(saved.postalArrivalText, "11/20 午前指定");
  const row = candidate(saved);
  assert.equal(row.rank, 1);
  assert.equal(candidate(saved, "2027-03-02"), null);
  assert.match(shippingAlertMessage("公演", "https://example.test", [row]), /折込日 2027-03-07｜必着 2027-03-07 午前中｜発送期限 2027-03-03/);
});

test("20:00 summarizes linked dates, window and day counts in one row and ignores mode alone", () => {
  const values = (insertionDate, shipping = {}) => insertionValues({ insertion: { ...postal, insertionDate,
    shipping: { ...DEFAULT_INSERTION_SHIPPING, arrivalMode: "auto", ...shipping } } });
  const before = values("2027-03-07");
  const after = values("2027-03-10", { arrivalWindow: "custom", arrivalWindowText: "15時まで", transitDays: 2, bufferDays: 2 });
  const event = { eventId: "shipping", targetId: "flyer", kind: "insertion", occurredAt: Timestamp.fromMillis(0), before, after };
  const [summary] = summarizeProjectLineChanges([event]);
  assert.equal(summarizeProjectLineChanges([event]).length, 1);
  for (const change of [
    "折込日：2027-03-07 → 2027-03-10", "必着日：2027-03-07 → 2027-03-10",
    "最終発送期限：2027-03-03 → 2027-03-06", "時間指定なし → 15時まで",
    "配送所要日数：3日 → 2日", "余裕日数：1日 → 2日",
  ]) assert.ok(summary.change.includes(change), change);
  assert.deepEqual(values("2027-03-07", { arrivalMode: "manual", arrivalDate: "2027-03-07" }), before);
});

test("only four days are eligible, based on Tokyo date", () => {
  const deadline = shippingDeadline(shipping);
  assert.equal(getTokyoDateString(new Date("2026-12-29T14:59:59Z")), "2026-12-29");
  assert.equal(getTokyoDateString(new Date("2026-12-29T15:00:00Z")), "2026-12-30");
  assert.deepEqual(["2026-12-26", "2026-12-27", "2026-12-28", "2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01"]
    .map((date) => shippingAlertRank(date, deadline)), [-1, 3, -1, 2, 1, 0, -1]);
});

test("candidate ignores nonpostal, cancelled, completed, shipped, legacy and post-cutoff records", () => {
  const data = { organizationName: "団体", performanceName: "公演", insertion: { method: "postal", status: "confirmed", shipping } };
  assert.equal(shippingAlertCandidate("i", data, "2026-12-30", 100).rank, 1);
  for (const patch of [{ method: "with_work" }, { status: "cancelled" }, { status: "completed" },
    { shipping: { ...shipping, shippedDate: "2026-12-29" } }, { shipping: undefined }]) {
    assert.equal(shippingAlertCandidate("i", { ...data, insertion: { ...data.insertion, ...patch } }, "2026-12-30", 100), null);
  }
  assert.equal(shippingAlertCandidate("i", { ...data, updatedAt: { toMillis: () => 101 } }, "2026-12-30", 100).rank, 1);
  assert.equal(shippingAlertCandidate("i", { ...data, createdAt: { toMillis: () => 101 } }, "2026-12-30", 100), null);
});

test("message is prioritized and falls back to counts within LINE length", () => {
  const row = { organization: "折込先", performance: "上演", quantity: 100, arrival: "2027-01-03", deadline: "2026-12-30" };
  const link = "https://example.test/flyers";
  const result = shippingAlertMessage("制作公演", link, [3, 0, 2, 1].map((rank) => ({ ...row, rank })));
  assert.match(result, /期限超過[\s\S]*本日発送期限[\s\S]*明日発送期限[\s\S]*発送準備/);
  assert.match(result, /100部｜必着 2027-01-03｜発送期限 2026-12-30/);
  const large = shippingAlertMessage("制作公演", link, Array.from({ length: 100 }, () => ({ ...row, organization: "長".repeat(100), rank: 1 })));
  assert.ok(large.length < 5000);
  assert.match(large, /本日発送期限（100件）/);
  assert.ok(large.endsWith(link));
});

test("settings validation deduplicates member IDs and ignores client-generated revisions", () => {
  assert.deepEqual(parseShippingSettings({ enabled: true, recipientUids: ["b", "a", "a"], revision: "ignored" }), { enabled: true, recipientUids: ["a", "b"] });
  assert.throws(() => parseShippingSettings({ enabled: true, recipientUids: ["other/user"] }));
});
