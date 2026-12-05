import { deepStrictEqual, equal, match, doesNotMatch } from "node:assert/strict";
import { describe, it } from "node:test";
import { formatPerformancePeriod, resolvePerformancePeriod, sortStaffRoles } from "../lib/performance.ts";
import { buildPerformanceExport, formatPerformanceExportText } from "../lib/performance-export.ts";
import { getPerformanceDateSnapshot } from "../lib/task-events.ts";

describe("public performance period", () => {
  it("derives the first and last valid dates regardless of row order or duplicate stages", () => {
    const performances = ["2027-03-14", "2027-02-30", "", "2027-03-12", "2027-03-12"].map((date) => ({ date }));
    const period = resolvePerformancePeriod(performances, { showStartDate: "2027-05-01", endDate: "2027-05-02" });
    deepStrictEqual(period, { start: "2027-03-12", end: "2027-03-14" });
    equal(formatPerformancePeriod(period), "2027-03-12 〜 2027-03-14");
    equal(getPerformanceDateSnapshot({ performances, show_start_date: "2027-05-01" }), period.start);
    equal(formatPerformancePeriod(resolvePerformancePeriod(performances.slice(3))), "2027-03-12");
  });

  it("preserves legacy preference and ignores invalid or missing dates", () => {
    const period = resolvePerformancePeriod([null, { date: "2026-02-29" }], {
      showStartDate: "2027-13-01", startDate: "2027-03-01", showEndDate: "2027-03-03", endDate: "2027-03-10",
    });
    deepStrictEqual(period, { start: "2027-03-01", end: "2027-03-03" });
    deepStrictEqual(resolvePerformancePeriod([], { startDate: "2028-02-29" }), { start: "2028-02-29", end: "2028-02-29" });
    equal(getPerformanceDateSnapshot({ show_end_date: "2027-03-03" }), null);
    equal(formatPerformancePeriod(resolvePerformancePeriod(undefined, { endDate: "2027-03-03" })), "2027-03-03");
    equal(formatPerformancePeriod(resolvePerformancePeriod([])), "期間未設定");
  });
});

const data = {
  performanceInfo: { title: "試験公演", durationMinutes: 90, seatsPerPerformance: 70,
    hasIntermission: false, organizer: "架空劇団", synopsis: "試験用のあらすじ" },
  venue: { name: "試験会場", hall: "小ホール", managerEmail: "secret-venue@example.test" },
  performances: [
    { id: "secret-show", date: "2027-03-14", openTime: "13:30", startTime: "14:00" },
    { id: "secret-show-2", date: "2027-03-12", startTime: "19:00", endTimeOverride: "20:40" },
  ],
  tickets: { isPaid: true, advanceGeneral: 2500, advanceStudent: 0, doorStudent: 1500, note: "学生証をご提示ください" },
  contact: { name: "公演事務局", phone: "000-0000-0000", email: "public@example.test", website: "https://example.test" },
  credits: [{ id: "secret-credit", type: "grant", name: "試験助成", hasLogo: true, note: "secret-credit-memo" }],
  attendance: { record: "secret-attendance" },
};
const cast = [
  { id: "secret-cast", personId: "secret-person", name: "非公開名", order: 1, displayName: "掲載名", role: "主役" },
  { id: "secret-cast2", personId: "secret-person", name: "旧本名", order: 2, role: "案内役", affiliation: "架空劇団" },
];
const staff = sortStaffRoles([
  { id: "secret-role", role: "舞台監督", order: 2, members: [] },
  { id: "secret-role2", role: "演出", order: 1, members: [
    { id: "secret-staff", name: "管理用名", creditName: "演出二", order: 2 },
    { id: "secret-staff2", name: "演出一", order: 1 },
  ] },
]);
const people = [{ id: "secret-person", displayName: "関係者表示名", linkedUserUid: "secret-uid",
  publicNote: "secret-memo", email: "secret-user@example.test" }];
const input = { data, period: resolvePerformancePeriod(data.performances), cast, staff, people, includeContactDetails: false };

describe("public performance export", () => {
  it("allows only public fields, preserves lineup order, and identifies fallback names", () => {
    const { publicData, fallbackNames, missing } = buildPerformanceExport(input);
    const json = JSON.stringify(publicData);
    const text = formatPerformanceExportText(publicData);
    equal(publicData.schemaVersion, 1);
    deepStrictEqual(publicData.cast.map(({ name }) => name), ["掲載名", "関係者表示名"]);
    deepStrictEqual(publicData.staff, [{ role: "演出", members: ["演出一", "演出二"] }, { role: "舞台監督", members: [] }]);
    deepStrictEqual(fallbackNames, ["CAST 2（案内役）：関係者表示名", "STAFF（演出）：演出一"]);
    deepStrictEqual(missing, ["当日一般"]);
    deepStrictEqual(publicData.timetable.map(({ endTime }) => endTime), ["15:30", "20:40"]);
    for (const output of [json, text]) {
      doesNotMatch(output, /secret-|personId|linkedUserUid|seatsPerPerformance|public@example|000-0000|非公開名|旧本名|管理用名/);
      match(output, /学生証をご提示ください/);
      match(output, /関係者表示名/);
    }
    match(text, /【チケット料金】\n有料公演\n前売一般：2,500円\n前売学生：0円\n当日一般：未設定\n当日学生：1,500円\n備考：学生証をご提示ください/);
    deepStrictEqual(JSON.parse(json).tickets, { isPaid: true, advanceGeneral: 2500, advanceStudent: 0,
      doorGeneral: null, doorStudent: 1500, note: "学生証をご提示ください" });
  });

  it("includes only explicitly opted-in contact details", () => {
    const { publicData } = buildPerformanceExport({ ...input, includeContactDetails: true });
    equal(publicData.contact.email, "public@example.test");
    match(formatPerformanceExportText(publicData), /電話：000-0000-0000/);
  });

  it("shows free admission without listing individual prices, even if prior prices are stored", () => {
    const { publicData } = buildPerformanceExport({
      ...input, data: { tickets: { ...data.tickets, isPaid: false, note: "要予約" } },
    });
    const json = JSON.parse(JSON.stringify(publicData));
    deepStrictEqual(json.tickets, { isPaid: false, advanceGeneral: null, advanceStudent: null,
      doorGeneral: null, doorStudent: null, note: "要予約" });
    const text = formatPerformanceExportText(publicData);
    match(text, /【チケット料金】\n無料公演\n備考：要予約(?:\n\n|$)/);
    doesNotMatch(text, /前売一般|前売学生|当日一般|当日学生|料金未設定/);
  });

  it("shows unconfigured pricing as distinct from free and includes a saved note", () => {
    const { publicData, missing } = buildPerformanceExport({
      ...input, data: { ...data, tickets: { isPaid: false, note: "料金は後日発表" } },
      ticketPricingConfigured: false, intermissionConfigured: false,
    });
    const json = JSON.parse(JSON.stringify(publicData));
    deepStrictEqual(json.tickets, { isPaid: null, advanceGeneral: null, advanceStudent: null,
      doorGeneral: null, doorStudent: null, note: "料金は後日発表" });
    equal(publicData.performance.hasIntermission, undefined);
    deepStrictEqual(missing, ["チケット料金"]);
    const text = formatPerformanceExportText(publicData);
    match(text, /【チケット料金】\n料金未設定\n備考：料金は後日発表(?:\n\n|$)/);
    doesNotMatch(text, /前売一般|前売学生|当日一般|当日学生|無料公演/);
    const noTickets = buildPerformanceExport({ ...input, data: {} }).publicData;
    equal(noTickets.tickets.isPaid, null);
    match(formatPerformanceExportText(noTickets), /【チケット料金】\n料金未設定$/);
  });
});
