"use client";

import { useState } from "react";
import { buildPerformanceExport, formatPerformanceExportText } from "@/lib/performance-export";
import styles from "./performance-info.module.css";

type ExportInput = Omit<Parameters<typeof buildPerformanceExport>[0], "includeContactDetails">;

export function PerformanceExport(props: ExportInput) {
  const [previewOpen, setPreviewOpen] = useState(false);
  const [includeContactDetails, setIncludeContactDetails] = useState(false);
  const { publicData, fallbackNames, missing } = buildPerformanceExport({ ...props, includeContactDetails });
  const json = JSON.stringify(publicData, null, 2);
  return (
    <section className={styles.exportSection} aria-labelledby="performance-export-heading">
      <h2 id="performance-export-heading">公開用公演情報の出力</h2>
      <button type="button" className={styles.editButton} aria-expanded={previewOpen}
        aria-controls="performance-export-preview" onClick={() => {
          if (previewOpen) setIncludeContactDetails(false);
          setPreviewOpen(!previewOpen);
        }}>
        {previewOpen ? "プレビューを閉じる" : "出力内容をプレビュー"}
      </button>
      {previewOpen && <div id="performance-export-preview" className={styles.exportPreview}>
        <label className={styles.checkboxField}>
          <input type="checkbox" checked={includeContactDetails} onChange={(event) => setIncludeContactDetails(event.target.checked)} />
          登録済みの問い合わせ用電話番号・メールアドレスを含める
        </label>
        <ExportReview
          key={JSON.stringify([json, fallbackNames, includeContactDetails])}
          json={json} text={formatPerformanceExportText(publicData)} missing={missing} fallbackNames={fallbackNames}
        />
      </div>}
    </section>
  );
}

function ExportReview({ json, text, fallbackNames, missing }: {
  json: string; text: string; fallbackNames: string[]; missing: string[];
}) {
  const [format, setFormat] = useState<"text" | "json">("text");
  const [confirmed, setConfirmed] = useState(false);
  const [feedback, setFeedback] = useState("");

  async function copy(value: string) {
    if (!confirmed) return;
    try {
      await navigator.clipboard.writeText(value);
      setFeedback("コピーしました。");
    } catch {
      setFeedback("コピーできませんでした。プレビューから直接選択してコピーできます。");
    }
  }

  function download() {
    if (!confirmed) return;
    const url = URL.createObjectURL(new Blob([json + "\n"], { type: "application/json;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "performance-info.json";
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setFeedback("JSONのダウンロードを開始しました。");
  }

  return <>
    <p>公開する前に、あらすじ・注意事項・備考などに個人情報が含まれていないか確認してください。</p>
    {missing.length > 0 && <p className={styles.exportWarning}>未入力：{missing.join("、")}</p>}
    {fallbackNames.length > 0 && <div className={styles.exportWarning}>
      <p>掲載名が未入力のため、次の名前がそのまま出力されます。</p>
      <ul>{fallbackNames.map((name, index) => <li key={index}>{name}</li>)}</ul>
    </div>}
    <div className={styles.exportActions} aria-label="プレビュー形式" role="group">
      <button type="button" className={styles.editButton} aria-pressed={format === "text"} onClick={() => setFormat("text")}>テキスト</button>
      <button type="button" className={styles.editButton} aria-pressed={format === "json"} onClick={() => setFormat("json")}>JSON</button>
    </div>
    <pre className={styles.exportText} aria-label={format === "text" ? "テキストプレビュー" : "JSONプレビュー"} tabIndex={0}>
      {format === "text" ? text : json}
    </pre>
    <label className={styles.checkboxField}>
      <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
      {fallbackNames.length ? "上記の出力予定名と公開内容を確認しました" : "公開内容を確認しました"}
    </label>
    <div className={styles.exportActions}>
      <button type="button" className={styles.editButton} disabled={!confirmed} onClick={() => void copy(text)}>テキストをコピー</button>
      <button type="button" className={styles.editButton} disabled={!confirmed} onClick={() => void copy(json)}>JSONをコピー</button>
      <button type="button" className={styles.editButton} disabled={!confirmed} onClick={download}>JSONをダウンロード</button>
    </div>
    {feedback && <p role="status">{feedback}</p>}
  </>;
}
