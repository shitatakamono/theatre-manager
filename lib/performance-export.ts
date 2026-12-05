import {
  formatPerformancePeriod,
  parsePerformanceDate,
  PERFORMANCE_CREDIT_LABELS,
  resolvePerformanceEndTime,
  sortStaffMembers,
  type CastMember,
  type ProjectPerformanceData,
  type resolvePerformancePeriod,
  type StaffRole,
} from "./performance.ts";
import { resolveCastMemberPerson, resolveStaffMemberPerson } from "./performance-people.ts";
import type { ProjectPerson } from "./people.ts";

const prices = [
  ["advanceGeneral", "前売一般"], ["advanceStudent", "前売学生"],
  ["doorGeneral", "当日一般"], ["doorStudent", "当日学生"],
] as const;

function text(value: unknown): string | undefined {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function amount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function time(value: unknown): string | undefined {
  return typeof value === "string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : undefined;
}

export function buildPerformanceExport({
  data, period, legacyTitle, cast, staff, people, includeContactDetails, intermissionConfigured = true,
  ticketPricingConfigured = true,
}: {
  data: ProjectPerformanceData;
  period: ReturnType<typeof resolvePerformancePeriod>;
  legacyTitle?: string;
  cast: readonly CastMember[];
  staff: readonly StaffRole[];
  people: readonly ProjectPerson[];
  includeContactDetails: boolean;
  intermissionConfigured?: boolean;
  ticketPricingConfigured?: boolean;
}) {
  const basic = data.performanceInfo;
  const venue = data.venue;
  const contact = data.contact;
  const tickets = data.tickets;
  const isPaid = ticketPricingConfigured && typeof tickets?.isPaid === "boolean" ? tickets.isPaid : null;
  const hasIntermission = intermissionConfigured && typeof basic?.hasIntermission === "boolean" ? basic.hasIntermission : undefined;
  const fallbackNames: string[] = [];
  const publicCast = cast.flatMap((member, index) => {
    const name = text(resolveCastMemberPerson(member, people).creditName);
    const role = text(member.role);
    const affiliation = text(member.affiliation);
    if (name && !text(member.displayName)) fallbackNames.push(`CAST ${index + 1}${role ? `（${role}）` : ""}：${name}`);
    return name || role || affiliation ? [{ name, role, affiliation }] : [];
  });
  const publicStaff = staff.flatMap((entry) => {
    const role = text(entry.role);
    const members = sortStaffMembers(entry.members).flatMap((member) => {
      const name = text(resolveStaffMemberPerson(member, people).creditName);
      if (name && !text(member.creditName)) fallbackNames.push(`STAFF${role ? `（${role}）` : ""}：${name}`);
      return name ? [name] : [];
    });
    return role || members.length ? [{ role, members }] : [];
  });
  const publicData = {
    schemaVersion: 1,
    performance: {
      name: text(basic?.performanceName),
      title: text(basic?.title) ?? text(legacyTitle),
      subtitle: text(basic?.subtitle),
      period: { start: period.start, end: period.end },
      durationMinutes: amount(basic?.durationMinutes),
      hasIntermission,
      intermissionMinutes: hasIntermission ? amount(basic?.intermissionMinutes) : undefined,
      ageRestriction: text(basic?.ageRestriction),
      notice: text(basic?.notice),
      synopsis: text(basic?.synopsis),
      organizer: text(basic?.organizer),
      coOrganizer: text(basic?.coOrganizer),
      support: text(basic?.support),
    },
    venue: {
      name: text(venue?.name), hall: text(venue?.hall), address: text(venue?.address),
      url: text(venue?.url), access: text(venue?.access),
    },
    timetable: (data.performances ?? []).map((show) => ({
      date: parsePerformanceDate(show.date) ? show.date : null,
      openTime: time(show.openTime),
      startTime: time(show.startTime),
      endTime: time(resolvePerformanceEndTime({
        startTime: time(show.startTime), endTimeOverride: time(show.endTimeOverride),
      }, amount(basic?.durationMinutes))),
    })),
    cast: publicCast,
    staff: publicStaff,
    tickets: {
      isPaid,
      advanceGeneral: isPaid === true ? amount(tickets?.advanceGeneral) ?? null : null,
      advanceStudent: isPaid === true ? amount(tickets?.advanceStudent) ?? null : null,
      doorGeneral: isPaid === true ? amount(tickets?.doorGeneral) ?? null : null,
      doorStudent: isPaid === true ? amount(tickets?.doorStudent) ?? null : null,
      note: text(tickets?.note),
    },
    credits: (data.credits ?? []).flatMap((credit) => {
      const name = text(credit.displayName) ?? text(credit.name);
      return Object.hasOwn(PERFORMANCE_CREDIT_LABELS, credit.type) && name ? [{ type: credit.type, name }] : [];
    }),
    contact: {
      name: text(contact?.name), website: text(contact?.website), x: text(contact?.x),
      instagram: text(contact?.instagram), otherSocial: text(contact?.other),
      phone: includeContactDetails ? text(contact?.phone) : undefined,
      email: includeContactDetails ? text(contact?.email) : undefined,
    },
  };
  const missing = [
    !publicData.performance.title && "公演タイトル",
    (!period.start || !period.end) && "公演期間",
    publicData.timetable.length === 0 && "公演タイムテーブル",
    publicData.timetable.some((show) => !show.date || !show.startTime) && "公演回の日付・開演時刻",
    !publicData.venue.name && "会場名",
    isPaid === null && "チケット料金",
    ...prices.filter(([key]) => isPaid === true && publicData.tickets[key] === null).map(([, label]) => label),
  ].filter((label): label is string => Boolean(label));
  return { publicData, fallbackNames, missing };
}

export function formatPerformanceExportText(data: ReturnType<typeof buildPerformanceExport>["publicData"]) {
  const p = data.performance;
  const v = data.venue;
  const c = data.contact;
  const line = (label: string, value?: string) => value ? `${label}：${value}` : "";
  const block = (title: string, values: string[]) =>
    values.some(Boolean) ? [`【${title}】`, ...values.filter(Boolean)].join("\n") : "";
  const intermission = p.hasIntermission === undefined ? undefined : p.hasIntermission
    ? p.intermissionMinutes === undefined ? "あり" : `あり（${p.intermissionMinutes}分）`
    : "なし";
  return [
    [p.name, p.title, p.subtitle].filter(Boolean).join("\n"),
    block("公演情報", [
      p.period.start || p.period.end ? line("公演期間", formatPerformancePeriod(p.period)) : "",
      line("会場", v.name), line("ホール", v.hall), line("所在地", v.address),
      line("会場URL", v.url), line("アクセス", v.access),
      line("上演時間", p.durationMinutes === undefined ? undefined : `${p.durationMinutes}分`),
      line("休憩", intermission), line("年齢制限", p.ageRestriction), line("注意事項", p.notice),
    ]),
    block("公演タイムテーブル", data.timetable.map((show) => [
      show.date ?? "日付未設定", line("開場", show.openTime), line("開演", show.startTime), line("終演", show.endTime),
    ].filter(Boolean).join("　"))),
    block("あらすじ", [p.synopsis ?? ""]),
    block("CAST", data.cast.map((member) => [
      member.role, member.name, member.affiliation ? `（${member.affiliation}）` : "",
    ].filter(Boolean).join("　"))),
    block("STAFF", data.staff.map((entry) =>
      [entry.role, entry.members.join("、")].filter(Boolean).join("："))),
    block("チケット料金", [
      data.tickets.isPaid === null ? "料金未設定" : data.tickets.isPaid ? "有料公演" : "無料公演",
      ...(data.tickets.isPaid === true ? prices.map(([key, label]) => {
        const value = data.tickets[key];
        return line(label, value === null ? "未設定" : `${value.toLocaleString("ja-JP")}円`);
      }) : []),
      line("備考", data.tickets.note),
    ]),
    block("クレジット", [
      line("主催", p.organizer), line("共催", p.coOrganizer), line("後援", p.support),
      ...data.credits.map((credit) => line(PERFORMANCE_CREDIT_LABELS[credit.type], credit.name)),
    ]),
    block("問い合わせ・公式情報", [
      line("問い合わせ先", c.name), line("公式サイト", c.website), line("X", c.x),
      line("Instagram", c.instagram), line("その他SNS", c.otherSocial), line("電話", c.phone), line("メール", c.email),
    ]),
  ].filter(Boolean).join("\n\n");
}
