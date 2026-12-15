import { deepStrictEqual, strictEqual, throws } from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describe, it } from "node:test";
import {
  buildExternalPerformanceValues, filterExternalPerformances,
  getExternalPerformanceCapabilities, getExternalPerformanceChangedFields,
  getInsertionDateTimeLabel, getInsertionStatusLabel, getInsertionSummary, groupExternalPerformances, isExternalPerformanceEnded, sortExternalPerformances,
} from "../lib/external-performances.ts";
import { getTokyoDateString } from "../lib/task-view.ts";

const base = {
  organizationName: " 劇団テスト ", performanceName: " 秋公演 ", startDate: "2026-11-15", endDate: "2026-11-16",
  venue: " テスト劇場 ", contact: " contact@example.test ", contactMethod: " メール ", contactPerson: " 担当者 ", note: " 確認中 ", insertion: null,
};

function item(id, overrides = {}) {
  return { id, ...buildExternalPerformanceValues(base), revision: 0, createdByUid: "u", updatedByUid: "u", ...overrides };
}

describe("external performance values", () => {
  it("marks a multi-day performance as ended only after its final day", () => {
    const performance = item("range", { startDate: "2026-12-06", endDate: "2026-12-08" });
    for (const today of ["2026-12-05", "2026-12-06", "2026-12-07", "2026-12-08"]) {
      strictEqual(isExternalPerformanceEnded(performance, today), false, today);
    }
    strictEqual(isExternalPerformanceEnded(performance, "2026-12-09"), true);
  });

  it("supports single-day records and uses the Tokyo midnight boundary", () => {
    const date = "2026-12-07";
    const beforeMidnight = getTokyoDateString(new Date("2026-12-07T14:59:59.999Z"));
    const midnight = getTokyoDateString(new Date("2026-12-07T15:00:00Z"));
    for (const dates of [{ startDate: date, endDate: "" }, { startDate: "", endDate: date }, { startDate: date, endDate: date }]) {
      strictEqual(isExternalPerformanceEnded(dates, beforeMidnight), false);
      strictEqual(isExternalPerformanceEnded(dates, midnight), true);
    }
  });

  it("keeps unknown, invalid, and reversed dates out of the ended display", () => {
    for (const dates of [
      { startDate: "", endDate: "" },
      { startDate: "未定", endDate: "" },
      { startDate: "2026-12-01", endDate: "2026-12-32" },
      { startDate: "2026-02-29", endDate: "2026-12-01" },
      { startDate: "2026-12-03", endDate: "2026-12-01" },
    ]) {
      strictEqual(isExternalPerformanceEnded(dates, "2026-12-07"), false);
    }
  });

  it("keeps performance dates independent of insertion progress and shipping", () => {
    const today = "2026-12-07";
    const past = item("past", { endDate: "2026-12-06" });
    const upcoming = item("upcoming", { startDate: "2026-12-08", endDate: "" });
    for (const status of ["completed", "contacted", "cancelled"]) {
      for (const shippedDate of ["", "2026-12-05"]) {
        const insertion = { method: "postal", status, shipping: { shippedDate } };
        const ended = { ...past, insertion };
        const scheduled = { ...upcoming, insertion };
        strictEqual(isExternalPerformanceEnded(ended, today), true);
        strictEqual(isExternalPerformanceEnded(scheduled, today), false);
        strictEqual(ended.insertion.status, status);
      }
    }
  });

  it("applies all existing filters before grouping and preserves each group's input order", () => {
    const today = "2026-12-07";
    const insertion = { method: "postal", status: "confirmed" };
    const records = [
      item("ended-pending", { insertion }),
      item("final-day", { endDate: today, insertion }),
      item("ended-cancelled", { insertion: { ...insertion, status: "cancelled" } }),
      item("future-complete", { startDate: "2026-12-10", endDate: "", insertion: { ...insertion, status: "completed" } }),
      item("ended-complete", { insertion: { ...insertion, status: "completed" } }),
      item("undated", { startDate: "", endDate: "" }),
      item("ended-no-insertion"),
    ];
    const checks = [
      ["all", ["final-day", "future-complete", "undated"], ["ended-pending", "ended-cancelled", "ended-complete", "ended-no-insertion"], 1],
      ["planned", ["final-day", "future-complete"], ["ended-pending", "ended-cancelled", "ended-complete"], 1],
      ["incomplete", ["final-day"], ["ended-pending"], 1],
      ["completed", ["future-complete"], ["ended-complete"], 0],
    ];
    for (const [filter, ongoingIds, endedIds, count] of checks) {
      const { ongoing, ended, incompleteEndedCount } = groupExternalPerformances(records, filter, today);
      deepStrictEqual(ongoing.map(({ id }) => id), ongoingIds);
      deepStrictEqual(ended.map(({ id }) => id), endedIds);
      strictEqual(incompleteEndedCount, count);
    }
  });

  it("updates the unfinished count from the saved insertion status independently of shipment", () => {
    const today = "2026-12-07";
    const shipped = item("shipped", { insertion: { method: "postal", status: "confirmed", shipping: { shippedDate: "2026-12-05" } } });
    const completed = { ...shipped, insertion: { ...shipped.insertion, status: "completed" } };
    deepStrictEqual(groupExternalPerformances([shipped], "incomplete", today), { ongoing: [], ended: [shipped], incompleteEndedCount: 1 });
    deepStrictEqual(groupExternalPerformances([completed], "incomplete", today), { ongoing: [], ended: [], incompleteEndedCount: 0 });
    deepStrictEqual(groupExternalPerformances([completed], "all", today), { ongoing: [], ended: [completed], incompleteEndedCount: 0 });
  });

  it("requires organization and performance names while keeping other fields optional", () => {
    const value = buildExternalPerformanceValues({ ...base, startDate: "", endDate: "", venue: "" });
    strictEqual(value.organizationName, "劇団テスト");
    strictEqual(value.performanceName, "秋公演");
    strictEqual(value.startDate, "");
    throws(() => buildExternalPerformanceValues({ ...base, organizationName: "" }), /団体名/);
    throws(() => buildExternalPerformanceValues({ ...base, performanceName: "" }), /公演名/);
    throws(() => buildExternalPerformanceValues({ ...base, endDate: "2026-11-14" }), /終了日/);
  });

  it("supports all insertion methods and stores postal details only for postal delivery", () => {
    for (const method of ["with_work", "without_work", "postal"]) {
      const value = buildExternalPerformanceValues({ ...base, insertion: {
        method, dateTimeText: "11/1 14時", quantity: "500", postalAddress: "住所", postalRecipient: "担当者様",
        postalArrivalText: "11/1午前", note: "折込メモ", status: "confirmed",
      }});
      strictEqual(value.insertion?.quantity, 500);
      strictEqual(value.insertion?.postalAddress, method === "postal" ? "住所" : "");
    }
    throws(() => buildExternalPerformanceValues({ ...base, insertion: {
      method: "postal", dateTimeText: "", quantity: "1.5", postalAddress: "", postalRecipient: "",
      postalArrivalText: "", note: "", status: "before_contact",
    }}), /整数/);
  });

  it("allows an undecided quantity but rejects zero, negative, decimal, and oversized values", () => {
    const insertion = { method: "with_work", dateTimeText: "11/20 18時頃", quantity: "", postalAddress: "", postalRecipient: "", postalArrivalText: "", note: "", status: "contacted" };
    const undecided = buildExternalPerformanceValues({ ...base, insertion });
    strictEqual(Object.hasOwn(undecided.insertion ?? {}, "quantity"), false);
    for (const quantity of ["0", "-1", "1.5", "1000001"]) {
      throws(() => buildExternalPerformanceValues({ ...base, insertion: { ...insertion, quantity } }), /整数/);
    }
  });

  it("sorts by start and end dates, puts undated records last, and uses stable text ties", () => {
    const input = [
      item("undated-b", { startDate: "", endDate: "", organizationName: "B団体" }),
      item("same-start-later-end", { startDate: "2026-11-10", endDate: "2026-11-13", organizationName: "A団体" }),
      item("same-start-no-end", { startDate: "2026-11-10", endDate: "", organizationName: "A団体" }),
      item("later-start", { startDate: "2026-11-20", endDate: "2026-11-21" }),
      item("same-start-early-end-b", { startDate: "2026-11-10", endDate: "2026-11-12", organizationName: "B団体" }),
      item("same-start-early-end-a2", { startDate: "2026-11-10", endDate: "2026-11-12", organizationName: "A団体", performanceName: "B公演" }),
      item("same-start-early-end-a1-z", { startDate: "2026-11-10", endDate: "2026-11-12", organizationName: "A団体", performanceName: "A公演" }),
      item("same-start-early-end-a1-a", { startDate: "2026-11-10", endDate: "2026-11-12", organizationName: "A団体", performanceName: "A公演" }),
      item("end-only", { startDate: "", endDate: "2026-12-01", organizationName: "A団体" }),
      item("undated-a", { startDate: "", endDate: "", organizationName: "A団体" }),
    ];
    const sorted = sortExternalPerformances(input);
    deepStrictEqual(sorted.map(({ id }) => id), [
      "same-start-early-end-a1-a", "same-start-early-end-a1-z", "same-start-early-end-a2",
      "same-start-early-end-b", "same-start-later-end", "same-start-no-end", "later-start",
      "end-only", "undated-a", "undated-b",
    ]);
    deepStrictEqual(input.map(({ id }) => id), [
      "undated-b", "same-start-later-end", "same-start-no-end", "later-start", "same-start-early-end-b",
      "same-start-early-end-a2", "same-start-early-end-a1-z", "same-start-early-end-a1-a", "end-only", "undated-a",
    ]);
  });

  it("keeps the date order when filtering insertion plans", () => {
    const earlier = item("earlier", { startDate: "2026-11-01", endDate: "2026-11-02", insertion: { method: "with_work", dateTimeText: "", quantity: 300, postalAddress: "", postalRecipient: "", postalArrivalText: "", note: "", status: "contacted" } });
    const later = item("later", { startDate: "2026-12-01", endDate: "2026-12-02", insertion: { ...earlier.insertion, status: "completed" } });
    const undated = item("undated", { startDate: "", endDate: "", insertion: { ...earlier.insertion } });
    const sorted = sortExternalPerformances([undated, later, earlier]);
    deepStrictEqual(filterExternalPerformances(sorted, "planned").map(({ id }) => id), ["earlier", "later", "undated"]);
    deepStrictEqual(filterExternalPerformances(sorted, "incomplete").map(({ id }) => id), ["earlier", "undated"]);
  });

  it("filters insertion plans and formats summaries without exposing details", () => {
    const pending = item("pending", { insertion: { method: "with_work", dateTimeText: "", quantity: 300, postalAddress: "", postalRecipient: "", postalArrivalText: "", note: "", status: "contacted" } });
    const completed = item("complete", { insertion: { ...pending.insertion, method: "postal", quantity: 500, status: "completed" } });
    const none = item("none");
    deepStrictEqual(filterExternalPerformances([pending, completed, none], "planned").map(({ id }) => id), ["pending", "complete"]);
    deepStrictEqual(filterExternalPerformances([pending, completed, none], "incomplete").map(({ id }) => id), ["pending"]);
    deepStrictEqual(filterExternalPerformances([pending, completed, none], "completed").map(({ id }) => id), ["complete"]);
    strictEqual(getInsertionSummary(null), "―");
    strictEqual(getInsertionSummary(pending.insertion), "300部・持込");
    strictEqual(getInsertionSummary(completed.insertion), "500部・郵送");
    strictEqual(getInsertionSummary({ ...pending.insertion, quantity: undefined }), "部数未定・持込");
    strictEqual(getInsertionDateTimeLabel(pending.insertion), "未定");
    strictEqual(getInsertionDateTimeLabel({ ...pending.insertion, dateTimeText: "11/20 18時頃" }), "11/20 18時頃");
    strictEqual(getInsertionDateTimeLabel({ ...completed.insertion, dateTimeText: "", postalArrivalText: "11/20必着" }), "補足：11/20必着");
    strictEqual(getInsertionStatusLabel(completed.insertion), "完了");
  });

  it("separates insertion-only changes and grants writes only to owner and editor", () => {
    const before = buildExternalPerformanceValues(base);
    const after = buildExternalPerformanceValues({ ...base, insertion: { method: "with_work", dateTimeText: "", quantity: "100", postalAddress: "", postalRecipient: "", postalArrivalText: "", note: "", status: "before_contact" } });
    deepStrictEqual(getExternalPerformanceChangedFields(before, after), ["折込情報追加"]);
    const completed = buildExternalPerformanceValues({ ...base, insertion: { ...after.insertion, quantity: "100", status: "completed" } });
    deepStrictEqual(getExternalPerformanceChangedFields(after, completed), ["折込完了"]);
    deepStrictEqual(getExternalPerformanceChangedFields(completed, before), ["折込情報削除"]);
    deepStrictEqual(getExternalPerformanceCapabilities("owner"), { canView: true, canEdit: true });
    deepStrictEqual(getExternalPerformanceCapabilities("editor"), { canView: true, canEdit: true });
    deepStrictEqual(getExternalPerformanceCapabilities("viewer"), { canView: true, canEdit: false });
  });

  it("keeps internal labels out of the UI and hides editing controls from viewers", async () => {
    const source = await readFile(new URL("../app/projects/[projectId]/external-performances/page.tsx", import.meta.url), "utf8");
    const csvSource = await readFile(new URL("../app/projects/[projectId]/external-performances/ExternalPerformanceCsvImport.tsx", import.meta.url), "utf8");
    strictEqual(source.includes("この公演に折込する"), true);
    strictEqual(source.includes("折込情報を編集"), true);
    strictEqual(source.includes("折込情報も削除されます"), true);
    strictEqual(source.includes("折込情報だけを削除"), true);
    strictEqual(source.includes("折込・受渡日時"), true);
    strictEqual(source.includes("<span>補足</span>"), true);
    strictEqual(source.includes("到着指定・補足"), false);
    strictEqual(source.includes("未定の場合は空欄"), true);
    strictEqual(source.includes("{canEdit && <div className={styles.rowActions}"), true);
    strictEqual(source.includes("canEdit && <div className={styles.headingActions}"), true);
    strictEqual(csvSource.includes("CSV取込"), true);
    strictEqual(csvSource.includes("重複スキップ"), true);
    strictEqual(csvSource.includes("確認した公演を登録"), true);
  });
});
