"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { getNotificationRecipients } from "@/lib/line-link-event-client";
import {
  countNotificationRecipients, NOTIFICATION_COLUMNS, RECIPIENT_GROUPS, RECIPIENT_SORTS, sortNotificationRecipients,
  type NotificationKind, type NotificationMatrix, type RecipientGroup, type RecipientSort, type RecipientStatus,
} from "@/lib/notification-recipients";
import styles from "./people.module.css";

const kinds = Object.keys(NOTIFICATION_COLUMNS) as NotificationKind[];
const marks = {
  ready: ["✓", "送信条件を満たす"],
  blocked: ["!", "対象・送信条件を満たさない"],
  excluded: ["—", "対象外"],
  paused: ["停止", "対象・通知停止中"],
  unknown: ["不明", "確認できません"],
} as const;

function Status({ status, label = marks[status][1] }: { status: RecipientStatus; label?: string }) {
  return <span className={styles.recipientStatus} data-status={status} title={label}>
    <span aria-hidden="true">{marks[status][0]}</span><span className={styles.srOnly}>{label}</span>
  </span>;
}

export function NotificationRecipientsPanel({ projectId }: { projectId: string }) {
  const [sort, setSort] = useState<RecipientSort>("cast");
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<{ refresh: number; data: NotificationMatrix | null } | null>(null);
  const snapshot = result?.refresh === refresh ? result : null;
  const matrix = snapshot?.data;
  const sortedRows = sortNotificationRecipients(matrix?.rows ?? [], sort);
  const groups = sort === "cast" ? (Object.keys(RECIPIENT_GROUPS) as RecipientGroup[])
    .map((group) => ({ label: RECIPIENT_GROUPS[group], rows: sortedRows.filter((row) => row.group === group) }))
    .filter(({ rows }) => rows.length > 0)
    : [{ label: null, rows: sortedRows }];
  useEffect(() => {
    const controller = new AbortController();
    void getNotificationRecipients(projectId, controller.signal)
      .then((data) => { if (!controller.signal.aborted) setResult({ refresh, data }); })
      .catch(() => { if (!controller.signal.aborted) setResult({ refresh, data: null }); });
    return () => controller.abort();
  }, [projectId, refresh]);

  return <section className={styles.recipientsPanel} aria-labelledby="notification-recipients-heading">
    <header className={styles.recipientsHeader}>
      <div><h2 id="notification-recipients-heading">通知対象一覧</h2>
        <p>通知が発生した場合の候補です。稽古や案件の条件によって実際の送信対象は変わります。</p></div>
      <div className={styles.recipientControls}>
        <label className={styles.sortControl}><span>並び順</span>
          <select value={sort} onChange={(event) => setSort(event.target.value as RecipientSort)}>
            {Object.entries(RECIPIENT_SORTS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <button className={styles.editButton} type="button" onClick={() => setRefresh((value) => value + 1)} disabled={!snapshot}>最新情報に更新</button>
      </div>
    </header>
    {!snapshot && <p role="status">通知対象を確認しています…</p>}
    {snapshot && !matrix && <p className={styles.error} role="alert">通知対象を取得できませんでした。最新情報に更新して再試行してください。</p>}
    {matrix && <>
      <ul className={styles.recipientLegend} aria-label="凡例">
        {(["ready", "blocked", "excluded", "unknown"] as const).map((status) =>
          <li key={status}><span aria-hidden="true" className={styles.recipientStatus} data-status={status}>{marks[status][0]}</span>{marks[status][1]}</li>)}
      </ul>
      <p className={styles.recipientScrollHint}>横にスクロールして全項目を表示</p>
      <div className={styles.recipientScroll} role="region" aria-label="通知対象の表。横にスクロールできます" tabIndex={0}>
        <table className={styles.recipientTable}>
          <thead><tr>
            <th scope="col">氏名</th><th scope="col">LINE連携</th>
            {kinds.map((kind) => <th scope="col" key={kind}>{NOTIFICATION_COLUMNS[kind].label}
              <small>{NOTIFICATION_COLUMNS[kind].condition}</small>
              {kind === "shipping" && matrix.shippingEnabled !== true &&
                <strong data-state={matrix.shippingEnabled === false ? "paused" : "unknown"}>
                  {matrix.shippingEnabled === false ? "停止中" : "設定不明"}
                </strong>}
            </th>)}
          </tr></thead>
          {groups.map(({ label, rows }) => <tbody key={label ?? "all"}>
            {label && <tr className={styles.recipientGroup}><th scope="rowgroup" colSpan={kinds.length + 2}><span>{label}</span></th></tr>}
            {rows.map((row, index) => <tr key={index}>
            <th scope="row">{row.name}</th>
            <td><Status status={row.line === "linked" ? "ready" : row.line === "not_linked" ? "excluded" : "unknown"}
              label={row.line === "linked" ? "LINE連携済み" : row.line === "not_linked" ? "LINE未連携" : "LINE連携状態を確認できません"} /></td>
            {kinds.map((kind) => <td key={kind}><Status status={row.notifications[kind].status} /></td>)}
            </tr>)}
          </tbody>)}
          <tfoot><tr><th scope="row">人数</th><td>—</td>{kinds.map((kind) => {
            const count = countNotificationRecipients(matrix, kind);
            return <td key={kind}><span>対象 {count.target}人{count.unknownTarget > 0 ? "以上" : ""}</span>
              <span>条件を満たす {count.ready}人</span>
              {count.unknown > 0 && <small>判定不明 {count.unknown}人</small>}</td>;
          })}</tr></tfoot>
        </table>
      </div>
      {matrix.rows.length === 0 && <p>通知対象を確認できる関係者はまだいません。</p>}
      <p className={styles.recipientHelp}>発送期限の通知設定は<Link href={`/projects/${projectId}/external-performances`}>他団体公演・折込</Link>から変更できます。</p>
    </>}
  </section>;
}
