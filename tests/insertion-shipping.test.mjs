import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_INSERTION_SHIPPING, shippingDeadline, shippingAlertRank, shippingAlertMessage, validateInsertionShipping } from "../lib/insertion-shipping.ts";
import { EMPTY_EXTERNAL_PERFORMANCE_INPUT, EMPTY_INSERTION_INPUT, buildExternalPerformanceValues } from "../lib/external-performances.ts";
import { getTokyoDateString } from "../lib/task-view.ts";
import { parseShippingSettings, shippingAlertCandidate } from "../lib/server/insertion-shipping-alert.ts";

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

test("legacy notes survive edits and shipped status can be removed independently of insertion status", () => {
  const base = { ...EMPTY_EXTERNAL_PERFORMANCE_INPUT, organizationName: "団体", performanceName: "公演" };
  const insertion = { ...EMPTY_INSERTION_INPUT, method: "postal", postalArrivalText: "12月ごろ・午前", status: "confirmed" };
  assert.equal(buildExternalPerformanceValues({ ...base, insertion }).insertion.shipping, undefined);
  for (const shippedDate of ["2026-12-26", ""]) {
    const saved = buildExternalPerformanceValues({ ...base, insertion: { ...insertion, shipping: { ...shipping, shippedDate } } }).insertion;
    assert.equal(saved.shipping.shippedDate, shippedDate);
    assert.equal(saved.postalArrivalText, insertion.postalArrivalText);
    assert.equal(saved.status, "confirmed");
  }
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
