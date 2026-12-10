import type { PersonLineStatus } from "./line-link-events.ts";

export const NOTIFICATION_COLUMNS = {
  rehearsalReminder: { label: "稽古前日", condition: "翌日に有効な稽古がある場合" },
  rehearsalChange: { label: "稽古変更", condition: "通知対象の変更がある場合" },
  shipping: { label: "発送期限", condition: "通知日・対象の郵送案件がある場合" },
  lineLink: { label: "LINE連携成立", condition: "関係者のLINE連携・再連携時" },
} as const;

export type NotificationKind = keyof typeof NOTIFICATION_COLUMNS;
export type RecipientStatus = "ready" | "blocked" | "excluded" | "paused" | "unknown";
export type RecipientCell = { target: boolean | null; status: RecipientStatus };
export const RECIPIENT_GROUPS = {
  cast: "キャスト",
  staff: "スタッフ",
  other: "その他の関係者",
  account: "アカウントのみ",
} as const;
export type RecipientGroup = keyof typeof RECIPIENT_GROUPS;
export const RECIPIENT_SORTS = {
  cast: "キャスト優先順",
  name: "氏名順",
  unlinked: "LINE未連携者優先順",
  people: "関係者一覧と同じ順",
} as const;
export type RecipientSort = keyof typeof RECIPIENT_SORTS;
export type NotificationMatrix = {
  shippingEnabled: boolean | null;
  rows: Array<{
    name: string;
    line: PersonLineStatus;
    group: RecipientGroup;
    peopleOrder: number | null;
    notifications: Record<NotificationKind, RecipientCell>;
  }>;
};

const groupOrder = { cast: 0, staff: 1, other: 2, account: 3 };
const lineOrder = { not_linked: 0, unknown: 1, linked: 2 };
const nameOrder = new Intl.Collator("ja");

export function sortNotificationRecipients(rows: readonly NotificationMatrix["rows"][number][], sort: RecipientSort) {
  return [...rows].sort((a, b) => {
    const byName = () => nameOrder.compare(a.name, b.name);
    const byGroup = groupOrder[a.group] - groupOrder[b.group];
    switch (sort) {
      case "name": return byName();
      case "people": return (a.peopleOrder ?? Number.MAX_SAFE_INTEGER) - (b.peopleOrder ?? Number.MAX_SAFE_INTEGER) || byName();
      case "unlinked": return lineOrder[a.line] - lineOrder[b.line] || byGroup || byName();
      case "cast": return byGroup || byName();
    }
  });
}

export function countNotificationRecipients(matrix: NotificationMatrix, kind: NotificationKind) {
  const cells = matrix.rows.map((row) => row.notifications[kind]);
  return {
    target: cells.filter((cell) => cell.target).length,
    unknownTarget: cells.filter((cell) => cell.target === null).length,
    ready: cells.filter((cell) => cell.status === "ready").length,
    unknown: cells.filter((cell) => cell.status === "unknown").length,
  };
}
