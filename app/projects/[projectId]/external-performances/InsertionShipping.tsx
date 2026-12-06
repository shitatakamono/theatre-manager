"use client";

import { useEffect, useState } from "react";
import { auth } from "@/lib/firebase";
import { DEFAULT_INSERTION_SHIPPING, shippingDeadline, shiftShippingDate, type InsertionShipping } from "@/lib/insertion-shipping";
import { getTokyoDateString } from "@/lib/task-view";
import type { ExternalPerformanceInsertion } from "@/lib/external-performances";
import styles from "./external-performances.module.css";

export function ShippingFields({ shipping = DEFAULT_INSERTION_SHIPPING, change }: {
  shipping?: InsertionShipping;
  change: (shipping: InsertionShipping) => void;
}) {
  const [manual, setManual] = useState(!!shipping.overrideDate);
  const [shipped, setShipped] = useState(!!shipping.shippedDate);
  const [review, setReview] = useState(false);
  const set = (patch: Partial<InsertionShipping>) => change({ ...shipping, ...patch });
  const deadline = shippingDeadline(shipping);
  return <fieldset className={styles.shippingFields}>
    <legend>郵送期限・発送状況</legend>
    <div className={styles.formGrid}>
      <label>必着日<input type="date" value={shipping.arrivalDate} onChange={(event) => {
        if (shipping.overrideDate) setReview(true);
        set({ arrivalDate: event.target.value });
      }} /></label>
      <label>配送所要日数<input type="number" min="0" max="365" required value={Number.isNaN(shipping.transitDays) ? "" : shipping.transitDays} onChange={(event) => set({ transitDays: event.target.valueAsNumber })} /></label>
      <label>余裕日数<input type="number" min="0" max="365" required value={Number.isNaN(shipping.bufferDays) ? "" : shipping.bufferDays} onChange={(event) => set({ bufferDays: event.target.valueAsNumber })} /></label>
      <p className={styles.deadline}>最終発送期限 <strong>{deadline || "未設定"}</strong><small>暦日で計算します。実際の配送日数は配送サービスでご確認ください。</small></p>
      <label className={styles.toggle}><input type="checkbox" checked={manual} onChange={(event) => {
        setManual(event.target.checked);
        setReview(false);
        if (!event.target.checked) set({ overrideDate: "" });
      }} /> 発送期限を手動設定</label>
      {manual && <label>手動の発送期限<input type="date" required max={shipping.arrivalDate || undefined} value={shipping.overrideDate} onChange={(event) => set({ overrideDate: event.target.value })} /></label>}
      {manual && review && <label className={styles.toggle}><input key={shipping.arrivalDate} type="checkbox" required /> 必着日変更後の発送期限を確認しました</label>}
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
  const deadline = shippingDeadline(insertion.shipping);
  const shippedDate = insertion.shipping?.shippedDate;
  const today = getTokyoDateString();
  const closed = insertion.status === "cancelled" || insertion.status === "completed";
  const status = shippedDate ? "発送済み" : closed || !deadline ? "未発送"
    : deadline < today ? "期限超過・未発送" : deadline === today ? "本日発送期限"
      : deadline <= shiftShippingDate(today, 3) ? "期限間近・未発送" : "未発送";
  const level = !shippedDate && !closed && deadline && (deadline < today ? "overdue" : deadline <= shiftShippingDate(today, 3) ? "soon" : undefined);
  return <div className={styles.shippingSummary} data-level={level || undefined}>
    <small>発送期限 {deadline || "未設定"}</small>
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
        <p>発送期限の3日前・前日・当日・翌日の午前9時（日本時間）に、指定したLINE連携済みの担当者へ通知します。</p>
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
