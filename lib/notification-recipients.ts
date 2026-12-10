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
export type NotificationMatrix = {
  shippingEnabled: boolean | null;
  rows: Array<{
    name: string;
    line: PersonLineStatus;
    notifications: Record<NotificationKind, RecipientCell>;
  }>;
};

export function countNotificationRecipients(matrix: NotificationMatrix, kind: NotificationKind) {
  const cells = matrix.rows.map((row) => row.notifications[kind]);
  return {
    target: cells.filter((cell) => cell.target).length,
    unknownTarget: cells.filter((cell) => cell.target === null).length,
    ready: cells.filter((cell) => cell.status === "ready").length,
    unknown: cells.filter((cell) => cell.status === "unknown").length,
  };
}
