"use client";

import { useEffect, useState } from "react";
import { auth } from "@/lib/firebase";
import {
  defaultProjectLineSettings, lineRecipientSelections, type ProjectLineSettings, type ProjectLineSettingsView,
} from "@/lib/project-line-settings";
import { useProjectAccess } from "../ProjectAccess";
import styles from "./project-line-settings.module.css";

async function requestSettings(projectId: string, settings?: ProjectLineSettings): Promise<ProjectLineSettingsView> {
  const token = await auth.currentUser?.getIdToken();
  if (!token) throw new Error("ログインが必要です。");
  const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/line-notification-settings`, {
    method: settings ? "PUT" : "GET",
    headers: { Authorization: `Bearer ${token}`, ...(settings ? { "Content-Type": "application/json" } : {}) },
    body: settings ? JSON.stringify(settings) : undefined,
    cache: "no-store",
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "LINE通知設定を読み込めませんでした。");
  return data;
}

export function ProjectLineSettingsPanel({ projectId }: { projectId: string }) {
  const { role } = useProjectAccess();
  return role === "owner" ? <OwnerLineSettings key={projectId} projectId={projectId} /> : null;
}

function OwnerLineSettings({ projectId }: { projectId: string }) {
  const [view, setView] = useState<ProjectLineSettingsView | null>(null);
  const [draft, setDraft] = useState(defaultProjectLineSettings);
  const [busy, setBusy] = useState(true);
  const [load, setLoad] = useState(0);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    let active = true;
    void requestSettings(projectId).then((result) => {
      if (!active) return;
      setView(result);
      setDraft(result.settings);
    }).catch((error: Error) => {
      if (active) setError(error.message);
    }).finally(() => {
      if (active) setBusy(false);
    });
    return () => { active = false; };
  }, [load, projectId]);

  function toggle(category: string | null, id: string, enabled: boolean) {
    setNotice("");
    setDraft((current) => {
      const selected = new Set(lineRecipientSelections(current, category));
      if (enabled) selected.add(id);
      else selected.delete(id);
      const values = [...selected].sort();
      if (category === null) return { ...current, insertion: values };
      return { ...current, attendance: { ...current.attendance, [category]: values } };
    });
  }

  async function save() {
    setError("");
    setNotice("");
    setBusy(true);
    try {
      const result = await requestSettings(projectId, draft);
      setView(result);
      setDraft(result.settings);
      setNotice("LINE通知設定を保存しました。");
    } catch (error) {
      setError(error instanceof Error ? error.message : "LINE通知設定を保存できませんでした。");
    } finally {
      setBusy(false);
    }
  }

  function fields(category: string | null, label: string) {
    const selected = new Set(lineRecipientSelections(draft, category));
    return <fieldset className={styles.recipients} disabled={busy}>
      <legend>{label}</legend>
      {view?.recipients.map(({ id, label, people }) => <label key={id}>
        <input type="checkbox" checked={selected.has(id)} onChange={(event) => toggle(category, id, event.target.checked)} />
        <span>
          <strong>{label}</strong>
          <small>{people.length ? people.map(({ name, lineStatus }) => (
            `${name}${lineStatus === "not_linked" ? "（LINE未連携）" : lineStatus === "unknown" ? "（連携状態不明）" : ""}`
          )).join("、") : "担当者なし"}</small>
        </span>
      </label>)}
      {!selected.size && <p className={styles.muted}>通知先なし</p>}
    </fieldset>;
  }

  return <section className={styles.panel} id="line-notification-settings" aria-labelledby="line-settings-title">
    <h2 id="line-settings-title">LINE通知設定</h2>
    <p className={styles.muted}>定時通知　毎日20:00（日本時間）</p>
    {error && <p role="alert" className={styles.error}>{error} <button type="button" disabled={busy} onClick={() => {
      setError("");
      setBusy(true);
      setLoad((current) => current + 1);
    }}>再読み込み</button></p>}
    {notice && <p role="status">{notice}</p>}
    {!view && busy && <p role="status">通知設定を読み込んでいます…</p>}
    {view && <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
      {fields(null, "折り込み情報変更通知")}
      <h3>稽古出欠変更通知</h3>
      <p className={styles.muted}>「その他」の自由入力区分は、名称を変更すると通知先が初期設定に戻ります。</p>
      {view.categories.map(({ id, label }) => <details key={id} className={styles.category}>
        <summary>{label}<small>通知先 {lineRecipientSelections(draft, id).length}件</small></summary>
        {fields(id, `${label}の通知先`)}
      </details>)}
      <div className={styles.actions}>
        <button type="button" disabled={busy} onClick={() => {
          setDraft(defaultProjectLineSettings());
          setNotice("初期設定に戻しました。保存すると反映されます。");
        }}>初期設定に戻す</button>
        <button type="submit" disabled={busy}>{busy ? "保存中…" : "設定を保存"}</button>
      </div>
    </form>}
  </section>;
}
