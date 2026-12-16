"use client";

import { useEffect, useState } from "react";
import { auth } from "@/lib/firebase";
import {
  ARRIVAL_WINDOW_OPTIONS, DEFAULT_INSERTION_SHIPPING, effectivePostalShipping, formatInsertionArrival,
  shippingDeadline, shiftShippingDate, type InsertionShipping,
} from "@/lib/insertion-shipping";
import { getTokyoDateString } from "@/lib/task-view";
import type { ExternalPerformanceInsertion } from "@/lib/external-performances";
import styles from "./external-performances.module.css";

const NO_SHIPPING_ALERT = "発送期限が未設定のため、発送期限アラートの対象外です。";

export function ShippingFields({ shipping = DEFAULT_INSERTION_SHIPPING, insertionDate, originalArrivalDate, change }: {
  shipping?: InsertionShipping;
  insertionDate: string;
  originalArrivalDate?: string;
  change: (shipping: InsertionShipping) => void;
}) {
  const [manual, setManual] = useState(!!shipping.overrideDate);
  const [shipped, setShipped] = useState(!!shipping.shippedDate);
  const autoArrival = shipping.arrivalMode !== "manual";
  const arrivalWindow = shipping.arrivalWindow ?? "none";
  const set = (patch: Partial<InsertionShipping>) => change({ ...shipping, ...patch });
  const deadline = shippingDeadline(shipping);
  return <fieldset className={styles.shippingFields}>
    <legend>郵送期限・発送状況</legend>
    <div className={styles.formGrid}>
      <label className={styles.wide}>必着日<input type="date" value={shipping.arrivalDate} onChange={(event) => {
        set(event.target.value ? { arrivalDate: event.target.value, arrivalMode: "manual" }
          : { arrivalDate: insertionDate, arrivalMode: "auto" });
      }} /></label>
      <div className={`${styles.wide} ${styles.arrivalActions}`}>
        {autoArrival ? <>
          <small>必着日：仮設定</small>
          {shipping.arrivalDate && <>
            <p>折込日から自動設定しています。この日付で確定しますか？</p>
            <button type="button" onClick={() => set({ arrivalMode: "manual" })}>この日付で確定する</button>
          </>}
        </> : <>
          <small>必着日：確定済み</small>{" "}
          <button type="button" onClick={() => set({ arrivalMode: "auto", arrivalDate: insertionDate })}>仮設定に戻す</button>
        </>}
      </div>
      <label className={styles.wide}>到着時間帯
        <select value={arrivalWindow} onChange={(event) => {
          const value = event.target.value as NonNullable<InsertionShipping["arrivalWindow"]>;
          set({ arrivalWindow: value, arrivalWindowText: value === "custom" ? shipping.arrivalWindowText ?? "" : "" });
        }}>
          {ARRIVAL_WINDOW_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
        </select>
        <small>配送時の希望を記録します。到着を保証するものではありません。</small>
      </label>
      {arrivalWindow === "custom" && <label className={styles.wide}>到着時間帯の自由入力
        <input required maxLength={100} placeholder="例：12:00〜14:00、15時まで"
          value={shipping.arrivalWindowText ?? ""} onChange={(event) => set({ arrivalWindowText: event.target.value })} />
      </label>}
      <label>配送所要日数<input type="number" min="0" max="365" required value={Number.isNaN(shipping.transitDays) ? "" : shipping.transitDays} onChange={(event) => set({ transitDays: event.target.valueAsNumber })} /></label>
      <label>余裕日数<input type="number" min="0" max="365" required value={Number.isNaN(shipping.bufferDays) ? "" : shipping.bufferDays} onChange={(event) => set({ bufferDays: event.target.valueAsNumber })} /></label>
      <p className={styles.deadline}>最終発送期限 <strong>{deadline || "未設定"}</strong>
        <small>{manual ? "手動設定" : "暦日で自動算出"}。実際の配送日数は配送サービスでご確認ください。</small>
        {!deadline && !shipped && <small role="status">{NO_SHIPPING_ALERT}</small>}
      </p>
      <label className={styles.toggle}><input type="checkbox" checked={manual} onChange={(event) => {
        setManual(event.target.checked);
        if (!event.target.checked) set({ overrideDate: "" });
      }} /> 発送期限を手動設定</label>
      {manual && <label>手動の発送期限<input type="date" required max={shipping.arrivalDate || undefined} value={shipping.overrideDate} onChange={(event) => set({ overrideDate: event.target.value })} /></label>}
      {manual && originalArrivalDate !== undefined && shipping.arrivalDate && shipping.arrivalDate !== originalArrivalDate
        && <label className={styles.toggle}><input key={shipping.arrivalDate} type="checkbox" required /> 必着日変更後の発送期限を確認しました</label>}
      {manual && shipping.overrideDate && !shipping.arrivalDate && <p className={styles.wide}>手動の発送期限は保持されます。必着日を設定すると適用されます。</p>}
      <label>発送状況<select value={shipped ? "shipped" : "pending"} onChange={(event) => {
        const next = event.target.value === "shipped";
        setShipped(next); set({ shippedDate: next ? getTokyoDateString() : "" });
      }}>
        <option value="pending">未発送</option><option value="shipped">発送済み</option>
      </select></label>
      {shipped && <label>発送日<input type="date" required value={shipping.shippedDate} onChange={(event) => set({ shippedDate: event.target.value })} /></label>}
    </div>
  </fieldset>;
}

export function ShippingSummary({ insertion, markShipped }: {
  insertion: ExternalPerformanceInsertion | null;
  markShipped?: () => void;
}) {
  if (insertion?.method !== "postal") return null;
  const shipping = effectivePostalShipping(insertion);
  const deadline = shippingDeadline(shipping);
  const arrival = formatInsertionArrival(shipping);
  const shippedDate = shipping?.shippedDate;
  const today = getTokyoDateString();
  const closed = insertion.status === "cancelled" || insertion.status === "completed";
  const status = shippedDate ? "発送済み" : closed || !deadline ? "未発送"
    : deadline < today ? "期限超過・未発送" : deadline === today ? "本日発送期限"
      : deadline <= shiftShippingDate(today, 3) ? "期限間近・未発送" : "未発送";
  const level = !shippedDate && !closed && deadline && (deadline < today ? "overdue" : deadline <= shiftShippingDate(today, 3) ? "soon" : undefined);
  return <div className={styles.shippingSummary} data-level={level || undefined}>
    {arrival && <small>必着日 {arrival}{shipping?.arrivalMode === "auto" ? "（仮設定）" : ""}</small>}
    <small>発送期限 {deadline || "未設定"}</small>
    {!deadline && !shippedDate && !closed && <small>{NO_SHIPPING_ALERT}</small>}
    <strong>{status}</strong>
    {shippedDate && <small>{shippedDate}</small>}
    {!shippedDate && !closed && markShipped && <button type="button" onClick={markShipped}>発送済みを登録</button>}
  </div>;
}

type ShippingSettings = {
  enabled: boolean;
  recipientUids: string[];
  members: Array<{ uid: string; name: string; lineStatus: "linked" | "not_linked" | "unknown" }>;
};
const LINE_LABEL = { linked: "LINE連携済み", not_linked: "LINE未連携", unknown: "LINE連携を確認できません" };

export function ShippingSettingsPanel({ projectId }: { projectId: string }) {
  const [settings, setSettings] = useState<ShippingSettings | null>(null);
  const [active, setActive] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const endpoint = `/api/projects/${encodeURIComponent(projectId)}/insertion-shipping-settings`;

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void (async () => {
      const token = await auth.currentUser?.getIdToken();
      const response = await fetch(endpoint, { headers: { Authorization: `Bearer ${token}` }, signal: controller.signal });
      if (!response.ok) throw new Error();
      const data: ShippingSettings = await response.json();
      if (!controller.signal.aborted) { setSettings(data); setError(""); }
    })().catch(() => { if (!controller.signal.aborted) setError("通知設定を読み込めませんでした。開き直して再試行してください。"); });
    return () => controller.abort();
  }, [active, endpoint]);

  return <details className={styles.shippingSettings} onToggle={(event) => setActive(event.currentTarget.open)}>
    <summary>折込郵送期限のLINE通知設定</summary>
    {error && <p className={styles.error} role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    {!settings && !error && active && <p>読み込み中…</p>}
    {settings && active && <form onSubmit={async (event) => {
      event.preventDefault(); setBusy(true); setError(""); setMessage("");
      try {
        const token = await auth.currentUser?.getIdToken();
        const response = await fetch(endpoint, { method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
          body: JSON.stringify({ enabled: settings.enabled, recipientUids: settings.recipientUids }) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error);
        setSettings(data); setMessage("通知設定を保存しました。");
      } catch (cause) { setError(cause instanceof Error ? cause.message : "通知設定を保存できませんでした。"); }
      finally { setBusy(false); }
    }}>
      <fieldset disabled={busy}>
        <legend>通知と折込担当者</legend>
        <label className={styles.toggle}><input type="checkbox" checked={settings.enabled} onChange={(event) => setSettings({ ...settings, enabled: event.target.checked })} /> この公演の通知を有効にする</label>
        <p>指定したLINE連携済みの担当者へ通知します。時刻は日本時間です。</p>
        <p>通常は、発送期限の3日前・前日・当日・翌日の午前9時です。週間予定・直前リマインドの運用開始後は、選択した制作担当者へ日曜の週間予定と3日前・前日のリマインドを午後8時に送ります。郵送の当日・翌日は午前9時です。</p>
        <div className={styles.recipientList}>{settings.members.map(({ uid, name, lineStatus }) => <label key={uid} className={styles.toggle}>
          <input type="checkbox" checked={settings.recipientUids.includes(uid)} onChange={(event) => setSettings({ ...settings,
            recipientUids: event.target.checked ? [...settings.recipientUids, uid] : settings.recipientUids.filter((id) => id !== uid),
          })} /><span>{name}<small>{LINE_LABEL[lineStatus]}</small></span>
        </label>)}</div>
        {!settings.recipientUids.length && <p>担当者が未指定のため、通知は送られません。</p>}
        <button type="submit" disabled={busy}>{busy ? "保存中…" : "通知設定を保存"}</button>
      </fieldset>
    </form>}
  </details>;
}
