export type InsertionShipping = {
  arrivalDate: string;
  transitDays: number;
  bufferDays: number;
  overrideDate: string;
  shippedDate: string;
};

export const DEFAULT_INSERTION_SHIPPING: InsertionShipping = {
  arrivalDate: "", transitDays: 3, bufferDays: 1, overrideDate: "", shippedDate: "",
};

export function isShippingDate(value: string): boolean {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export function shiftShippingDate(date: string, days: number): string {
  return new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10);
}

export function shippingDeadline(shipping?: InsertionShipping): string {
  if (!shipping || !isShippingDate(shipping.arrivalDate)) return "";
  if (shipping.overrideDate) {
    return isShippingDate(shipping.overrideDate) && shipping.overrideDate <= shipping.arrivalDate ? shipping.overrideDate : "";
  }
  const { transitDays, bufferDays } = shipping;
  if (![transitDays, bufferDays].every((days) => Number.isInteger(days) && days >= 0 && days <= 365)) return "";
  return shiftShippingDate(shipping.arrivalDate, -transitDays - bufferDays);
}

export function validateInsertionShipping(shipping: InsertionShipping): InsertionShipping {
  if (![shipping.arrivalDate, shipping.overrideDate, shipping.shippedDate].every((date) => date === "" || isShippingDate(date))) {
    throw new Error("郵送の日付を正しく入力してください。");
  }
  if (![shipping.transitDays, shipping.bufferDays].every((days) => Number.isInteger(days) && days >= 0 && days <= 365)) {
    throw new Error("所要日数と余裕日数は0〜365の整数で入力してください。");
  }
  if (shipping.overrideDate && (!shipping.arrivalDate || shipping.overrideDate > shipping.arrivalDate)) {
    throw new Error("手動の発送期限は必着日以前に設定してください。");
  }
  const { arrivalDate, transitDays, bufferDays, overrideDate, shippedDate } = shipping;
  return { arrivalDate, transitDays, bufferDays, overrideDate, shippedDate };
}

export const SHIPPING_ALERTS = [
  { days: 1, label: "期限超過・未発送" },
  { days: 0, label: "本日発送期限" },
  { days: -1, label: "明日発送期限" },
  { days: -3, label: "発送準備" },
] as const;

export function shippingAlertRank(today: string, deadline: string): number {
  if (!deadline) return -1;
  return SHIPPING_ALERTS.findIndex(({ days }) => shiftShippingDate(deadline, days) === today);
}

export type ShippingAlertCandidate = {
  id: string; organization: string; performance: string; quantity?: number;
  arrival: string; deadline: string; rank: number;
};

export function shippingAlertMessage(project: string, link: string, rows: ShippingAlertCandidate[]): string {
  const header = `【折込郵送期限】${project.slice(0, 200)}`;
  const groups = SHIPPING_ALERTS.flatMap(({ label }, rank) => {
    const matches = rows.filter((row) => row.rank === rank);
    if (!matches.length) return [];
    return [{ summary: `${label}（${matches.length}件）`, lines: matches.map((row) =>
      `・${row.organization}／${row.performance}｜${row.quantity === undefined ? "部数未定" : `${row.quantity}部`}｜必着 ${row.arrival}｜発送期限 ${row.deadline}`) }];
  });
  const full = [header, ...groups.flatMap(({ summary, lines }) => [summary, ...lines]), link].join("\n");
  return full.length <= 4800 ? full : [header, ...groups.map(({ summary }) => summary), "詳細は折込管理を確認してください。", link].join("\n");
}
