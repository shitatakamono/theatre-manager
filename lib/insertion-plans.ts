import { insertionWorkersMissing, isExternalPerformanceEnded, type ExternalPerformanceValues } from "./external-performances.ts";
import {
  effectivePostalShipping, formatInsertionArrival, getInsertionDate, shiftShippingDate, shippingDeadline,
} from "./insertion-shipping.ts";

export type InsertionPlan = {
  id: string;
  organization: string;
  performance: string;
  quantity?: number;
  deadline: string;
  method: "postal" | "with_work" | "without_work";
  workers?: string;
  missingWorkers: boolean;
  arrival: string;
  rank: number;
  reminder: boolean;
  weekly: boolean;
};

export function insertionPlanPeriod(today: string) {
  return new Date(today + "T00:00:00Z").getUTCDay() === 0
    ? [shiftShippingDate(today, 1), shiftShippingDate(today, 7)] as const : undefined;
}

export function insertionPlan(
  id: string, data: Pick<ExternalPerformanceValues, "insertion" | "startDate" | "endDate" | "organizationName" | "performanceName">,
  today: string, priorReminders: ReadonlySet<string>,
): InsertionPlan | null {
  const insertion = data.insertion;
  if (!insertion || ["completed", "cancelled"].includes(insertion.status) || isExternalPerformanceEnded(data, today)) return null;
  const shipping = effectivePostalShipping(insertion);
  if (insertion.method === "postal" && (!shipping || shipping.shippedDate
    || (shipping.arrivalMode === "auto" && insertion.shipping?.arrivalMode !== "auto"))) return null;
  const deadline = shipping ? shippingDeadline(shipping) : getInsertionDate(insertion);
  if (!deadline || deadline < today) return null;
  const rank = [0, 1, 2, 3].findIndex((days) => shiftShippingDate(today, days) === deadline);
  const key = insertionReminderKey({ id, method: insertion.method, deadline });
  const reminder = rank === 1 || rank === 3 || ((rank === 0 || rank === 2) && !priorReminders.has(key));
  const period = insertionPlanPeriod(today);
  const weekly = !!period && deadline >= period[0] && deadline <= period[1];
  if (!reminder && !weekly) return null;
  return {
    id, organization: data.organizationName, performance: data.performanceName, quantity: insertion.quantity,
    deadline, method: insertion.method, rank, reminder, weekly,
    workers: insertion.method === "with_work" ? insertion.workers?.trim() : undefined,
    missingWorkers: insertionWorkersMissing(insertion),
    arrival: shipping ? formatInsertionArrival(shipping) + (shipping.arrivalMode === "auto" ? "（仮設定）" : "") : "",
  };
}

export function insertionReminderKey({ id, method, deadline }: Pick<InsertionPlan, "id" | "method" | "deadline">) {
  return JSON.stringify([id, method, deadline]);
}

const dateLabel = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", weekday: "short" });
const formatDate = (day: string) => dateLabel.format(new Date(day + "T00:00:00+09:00"));

export function insertionPlanMessage(project: string, link: string, today: string, rows: InsertionPlan[]): string {
  const weekly = rows.some((row) => row.weekly);
  const reminder = rows.some((row) => row.reminder);
  const period = weekly ? insertionPlanPeriod(today) : undefined;
  const header = [
    weekly ? "【今週のチラシ折込予定】" : "【チラシ折込リマインド】",
    project.slice(0, 200),
    ...(period ? [`${formatDate(period[0])}〜${formatDate(period[1])}`] : []),
    ...(weekly && reminder ? ["直前リマインドも含みます"] : []),
    `対象：${rows.length}件`,
  ].join("\n");
  const urgency = ["本日", "明日", "2日後", "3日後"];
  const entries = [...rows].sort((a, b) => a.deadline.localeCompare(b.deadline) || a.id.localeCompare(b.id)).map((row) => [
    `■ ${formatDate(row.deadline)} ${row.method === "postal" ? "発送期限（郵送）" : "持ち込み"}${row.reminder ? `・${urgency[row.rank]}` : ""}`,
    `${row.organization}／${row.performance}`,
    row.quantity === undefined ? "枚数：未定" : `枚数：${row.quantity}枚`,
    row.workers ? `作業者：${row.workers}` : row.missingWorkers ? "⚠ 作業者未設定" : "",
    row.arrival ? `必着日：${row.arrival}` : "",
  ].filter(Boolean).join("\n"));
  const footer = "\n\n準備・対応状況をご確認ください。\n" + link;
  let text = header;
  let included = 0;
  for (const entry of entries) {
    if (text.length + entry.length + footer.length + 40 > 4800) break;
    text += "\n\n" + entry;
    included++;
  }
  return text + (included < entries.length ? `\n\nほか${entries.length - included}件は折込管理で確認できます。` : "") + footer;
}
