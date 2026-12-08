"use client";

import { useEffect, useState } from "react";
import { getProjectFlyers } from "@/lib/flyer-store";
import type { Flyer } from "@/lib/flyers";
import styles from "./production-task-flyers.module.css";

type FlyerResult = {
  scope: string;
  attempt: number;
  status: "ready" | "error";
  records: readonly Flyer[] | null;
};

const EMPTY_FLYERS: readonly Flyer[] = [];

export function useProductionTaskFlyers(projectId: string, uid: string) {
  const scope = JSON.stringify([projectId, uid]);
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<FlyerResult>();
  const scoped = result?.scope === scope ? result : undefined;
  const status = scoped?.attempt === attempt ? scoped.status : "loading";
  const records = scoped?.records ?? null;

  useEffect(() => {
    if (!uid) return;
    let active = true;
    // An offline SDK cache can otherwise look like a successful empty collection.
    void getProjectFlyers(projectId, undefined, "server").then(
      (loaded) => { if (active) setResult({ scope, attempt, status: "ready", records: loaded }); },
      (error: unknown) => {
        const accessDenied = error instanceof Error && "code" in error &&
          (error.code === "permission-denied" || error.code === "unauthenticated");
        if (active) setResult((previous) => ({
          scope, attempt, status: "error", records: !accessDenied && previous?.scope === scope ? previous.records : null,
        }));
      },
    );
    return () => { active = false; };
  }, [attempt, projectId, scope, uid]);

  function refresh() {
    if (scoped?.attempt === attempt) setAttempt((current) => current === attempt ? current + 1 : current);
  }

  return { flyers: records ?? EMPTY_FLYERS, status, hasPreviousResult: records !== null, refresh } as const;
}

export function ProductionTaskFlyerStatus({ flyers, status, hasPreviousResult, refresh }: ReturnType<typeof useProductionTaskFlyers>) {
  const message = status === "loading" ? (hasPreviousResult ? "チラシ情報を再取得中…" : "チラシ情報を読み込み中…")
    : status === "error"
      ? (hasPreviousResult
        ? "チラシ情報を読み込めませんでした。前回取得した情報を表示しています。"
        : "チラシ情報を読み込めませんでした。一部の制作タスクが表示されていない可能性があります。")
      : flyers.length === 0 ? "個別チラシは未登録です。" : null;

  return <div className={styles.status} data-status={status}>
    {message && <span role={status === "error" ? "alert" : "status"}>{message}</span>}
    {(status !== "loading" || hasPreviousResult) && <button type="button" disabled={status === "loading"} onClick={refresh}>
      {status === "error" ? "チラシ情報を再取得" : "チラシ情報を更新"}
    </button>}
  </div>;
}
