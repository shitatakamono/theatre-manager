export const ARRIVAL_WINDOW_OPTIONS = [
  { value: "none", label: "時間指定なし" },
  { value: "morning", label: "午前中" },
  { value: "14-16", label: "14:00〜16:00" },
  { value: "16-18", label: "16:00〜18:00" },
  { value: "18-20", label: "18:00〜20:00" },
  { value: "19-21", label: "19:00〜21:00" },
  { value: "custom", label: "自由入力" },
] as const;
type ArrivalWindow = (typeof ARRIVAL_WINDOW_OPTIONS)[number]["value"];

export type InsertionShipping = {
  arrivalDate: string;
  transitDays: number;
  bufferDays: number;
  overrideDate: string;
  shippedDate: string;
  arrivalMode?: "auto" | "manual";
  arrivalWindow?: ArrivalWindow;
  arrivalWindowText?: string;
};

type PostalDates = {
  method: string;
  insertionDate?: string;
  dateTimeText?: string;
  shipping?: InsertionShipping;
};

export const DEFAULT_INSERTION_SHIPPING: InsertionShipping = {
  arrivalDate: "", transitDays: 3, bufferDays: 1, overrideDate: "", shippedDate: "",
};

export function isShippingDate(value: string): boolean {
  if (!/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export function getInsertionDate(insertion: Pick<PostalDates, "insertionDate" | "dateTimeText">): string {
  // A deliberately cleared date must not fall back to the preserved legacy text.
  if (insertion.insertionDate !== undefined) {
    return isShippingDate(insertion.insertionDate) ? insertion.insertionDate : "";
  }
  const legacy = typeof insertion.dateTimeText === "string" ? insertion.dateTimeText.trim() : "";
  const fullDate = /^(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日$/.exec(legacy);
  const date = fullDate ? [fullDate[1], fullDate[2].padStart(2, "0"), fullDate[3].padStart(2, "0")].join("-") : legacy;
  return isShippingDate(date) ? date : "";
}

export function effectivePostalShipping(insertion: PostalDates): InsertionShipping | undefined {
  if (insertion.method !== "postal") return undefined;
  const shipping = insertion.shipping ?? DEFAULT_INSERTION_SHIPPING;
  const arrivalMode = shipping.arrivalMode ?? (shipping.arrivalDate ? "manual" : "auto");
  return {
    ...shipping,
    arrivalMode,
    arrivalDate: arrivalMode === "auto" ? getInsertionDate(insertion) : shipping.arrivalDate,
    arrivalWindow: shipping.arrivalWindow ?? "none",
  };
}

export function arrivalWindowLabel(shipping?: InsertionShipping): string {
  const window = shipping?.arrivalWindow;
  if (window === "custom") return shipping?.arrivalWindowText?.trim() ?? "";
  return window && window !== "none" ? ARRIVAL_WINDOW_OPTIONS.find(({ value }) => value === window)?.label ?? "" : "";
}

export function formatInsertionArrival(shipping?: InsertionShipping): string {
  const date = shipping?.arrivalDate;
  if (!date || !isShippingDate(date)) return "";
  const weekday = new Intl.DateTimeFormat("ja-JP", { timeZone: "Asia/Tokyo", weekday: "short" })
    .format(new Date(`${date}T00:00:00+09:00`));
  const label = `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日（${weekday}）`;
  return [label, arrivalWindowLabel(shipping)].filter(Boolean).join(" ");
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
  if (shipping.overrideDate && ((!shipping.arrivalDate && !shipping.arrivalMode)
    || (shipping.arrivalDate && shipping.overrideDate > shipping.arrivalDate))) {
    throw new Error("手動の発送期限は必着日以前に設定してください。");
  }
  const { arrivalDate, transitDays, bufferDays, overrideDate, shippedDate, arrivalMode, arrivalWindow } = shipping;
  if (arrivalMode !== undefined && arrivalMode !== "auto" && arrivalMode !== "manual") {
    throw new Error("必着日の設定方法が不正です。");
  }
  if (arrivalWindow !== undefined && !ARRIVAL_WINDOW_OPTIONS.some(({ value }) => value === arrivalWindow)) {
    throw new Error("到着時間帯を選択してください。");
  }
  const arrivalWindowText = arrivalWindow === "custom" ? shipping.arrivalWindowText?.trim() ?? "" : "";
  if (arrivalWindow === "custom" && (!arrivalWindowText || arrivalWindowText.length > 100)) {
    throw new Error("到着時間帯を100文字以内で入力してください。");
  }
  return {
    arrivalDate, transitDays, bufferDays, overrideDate, shippedDate,
    ...(arrivalMode !== undefined ? { arrivalMode } : {}),
    ...(arrivalWindow !== undefined ? { arrivalWindow } : {}),
    ...(arrivalWindowText ? { arrivalWindowText } : {}),
  };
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
  insertionDate?: string; arrivalWindow?: string;
};

export function shippingAlertMessage(project: string, link: string, rows: ShippingAlertCandidate[]): string {
  const header = `【折込郵送期限】${project.slice(0, 200)}`;
  const groups = SHIPPING_ALERTS.flatMap(({ label }, rank) => {
    const matches = rows.filter((row) => row.rank === rank);
    if (!matches.length) return [];
    return [{ summary: `${label}（${matches.length}件）`, lines: matches.map((row) =>
      `・${row.organization}／${row.performance}｜${row.quantity === undefined ? "部数未定" : `${row.quantity}部`}`
        + (row.insertionDate ? `｜折込日 ${row.insertionDate}` : "")
        + `｜必着 ${[row.arrival, row.arrivalWindow].filter(Boolean).join(" ")}｜発送期限 ${row.deadline}`
        + (row.insertionDate || row.arrivalWindow ? "｜未発送" : "")) }];
  });
  const full = [header, ...groups.flatMap(({ summary, lines }) => [summary, ...lines]), link].join("\n");
  return full.length <= 4800 ? full : [header, ...groups.map(({ summary }) => summary), "詳細は折込管理を確認してください。", link].join("\n");
}
