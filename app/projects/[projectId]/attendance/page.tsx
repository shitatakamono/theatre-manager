"use client";

import Link from "next/link";
import { use, useEffect, useMemo, useState } from "react";
import { useAuth } from "@/app/AuthProvider";
import {
  cancelProjectAttendanceRecord,
  getProjectAttendanceRecords,
  upsertProjectAttendanceRecords,
  type AttendanceRecord,
  type AttendanceStatus,
} from "@/lib/attendance";
import {
  getAttendanceParticipationMode,
  getSelfAttendanceRehearsals,
} from "@/lib/attendance-participation";
import {
  getAttendanceLastEditableDate,
  isSelfAttendanceLocked,
} from "@/lib/attendance-deadline";
import {
  buildAttendanceDrafts,
  buildFutureRehearsalDays,
  findSelfParticipant,
  formatRehearsalDayItem,
  getChangedAttendanceInputs,
  type AttendanceDraft,
} from "@/lib/attendance-view";
import { getProjectPerformanceData } from "@/lib/firestore";
import type { CastMember, StaffRole } from "@/lib/performance";
import { getProjectPeopleWithFallback, type ProjectPerson } from "@/lib/people";
import { getAllProjectRehearsals, type Rehearsal } from "@/lib/rehearsals";
import { useProjectAccess } from "../ProjectAccess";
import { RehearsalSectionNavigation } from "../RehearsalSectionNavigation";
import styles from "./attendance.module.css";

const STATUS_OPTIONS: { value: AttendanceStatus; label: string; mark: string }[] = [
  { value: "attending", label: "参加", mark: "○" },
  { value: "absent", label: "不参加", mark: "×" },
  { value: "tentative", label: "未定", mark: "△" },
];

const STATUS_LABELS: Record<AttendanceStatus, string> = {
  attending: "参加",
  absent: "不参加",
  tentative: "未定",
};

function formatDate(date: string): string {
  return new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo",
    month: "numeric",
    day: "numeric",
    weekday: "short",
  }).format(new Date(`${date}T00:00:00+09:00`));
}

async function fetchAttendancePageData(projectId: string) {
  const [participants, rehearsals, records, project] = await Promise.all([
    getProjectPeopleWithFallback(projectId),
    getAllProjectRehearsals(projectId),
    getProjectAttendanceRecords(projectId),
    getProjectPerformanceData(projectId),
  ]);
  return {
    participants,
    rehearsals,
    records,
    cast: project?.data.cast ?? [],
    staff: project?.data.staff ?? [],
  };
}

export default function AttendancePage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = use(params);
  const { profile } = useAuth();
  const { role } = useProjectAccess();
  const [participants, setParticipants] = useState<ProjectPerson[]>([]);
  const [rehearsals, setRehearsals] = useState<Rehearsal[]>([]);
  const [cast, setCast] = useState<CastMember[]>([]);
  const [staff, setStaff] = useState<StaffRole[]>([]);
  const [records, setRecords] = useState<AttendanceRecord[]>([]);
  const [drafts, setDrafts] = useState<Record<string, AttendanceDraft>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [saveError, setSaveError] = useState("");
  const [notice, setNotice] = useState("");
  const [currentTime, setCurrentTime] = useState(() => new Date());

  const selfParticipant = useMemo(
    () => profile ? findSelfParticipant(participants, profile.uid) : null,
    [participants, profile]
  );
  const participationMode = useMemo(() => selfParticipant
    ? getAttendanceParticipationMode(selfParticipant, cast, staff)
    : "disabled", [cast, selfParticipant, staff]);
  const allFutureDays = useMemo(() => buildFutureRehearsalDays(rehearsals), [rehearsals]);
  const days = useMemo(() => buildFutureRehearsalDays(selfParticipant
    ? getSelfAttendanceRehearsals(selfParticipant, rehearsals, cast, staff)
    : []), [cast, rehearsals, selfParticipant, staff]);
  const viewerLockApplies = role !== "owner" && role !== "editor";
  const hasEditableDay = !viewerLockApplies
    || days.some((day) => !isSelfAttendanceLocked(day.date, currentTime));

  async function load() {
    setLoading(true);
    setLoadError("");
    try {
      const { participants: participantItems, rehearsals: rehearsalItems, records: attendanceItems, cast: castItems, staff: staffItems } = await fetchAttendancePageData(projectId);
      setParticipants(participantItems);
      setRehearsals(rehearsalItems);
      setRecords(attendanceItems);
      setCast(castItems);
      setStaff(staffItems);
      const self = profile ? findSelfParticipant(participantItems, profile.uid) : null;
      const futureDays = buildFutureRehearsalDays(self
        ? getSelfAttendanceRehearsals(self, rehearsalItems, castItems, staffItems)
        : []);
      setDrafts(self ? buildAttendanceDrafts(futureDays, self.id, attendanceItems) : {});
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "出欠情報を読み込めませんでした");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let active = true;
    void fetchAttendancePageData(projectId)
      .then(({ participants: participantItems, rehearsals: rehearsalItems, records: attendanceItems, cast: castItems, staff: staffItems }) => {
        if (!active) return;
        setParticipants(participantItems);
        setRehearsals(rehearsalItems);
        setRecords(attendanceItems);
        setCast(castItems);
        setStaff(staffItems);
        const self = profile ? findSelfParticipant(participantItems, profile.uid) : null;
        const selfRehearsals = self
          ? getSelfAttendanceRehearsals(self, rehearsalItems, castItems, staffItems)
          : [];
        setDrafts(self ? buildAttendanceDrafts(buildFutureRehearsalDays(selfRehearsals), self.id, attendanceItems) : {});
      })
      .catch((error: unknown) => {
        if (active) setLoadError(error instanceof Error ? error.message : "出欠情報を読み込めませんでした");
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [projectId, profile]);

  useEffect(() => {
    const timer = window.setInterval(() => setCurrentTime(new Date()), 60_000);
    return () => window.clearInterval(timer);
  }, []);

  function patchDraft(date: string, patch: Partial<AttendanceDraft>) {
    if (viewerLockApplies && isSelfAttendanceLocked(date, currentTime)) return;
    setDrafts((current) => ({ ...current, [date]: { ...current[date], ...patch } }));
    setNotice("");
    setSaveError("");
  }

  function selectStatus(date: string, status: AttendanceStatus) {
    if (viewerLockApplies && isSelfAttendanceLocked(date, currentTime)) return;
    const day = days.find((item) => item.date === date);
    patchDraft(date, status === "attending" ? {
      status,
      availableFrom: drafts[date]?.availableFrom ?? day?.fullTimeRange?.from ?? null,
      availableUntil: drafts[date]?.availableUntil ?? day?.fullTimeRange?.until ?? null,
    } : { status, availableFrom: null, availableUntil: null });
  }

  async function cancelAttendance(record: AttendanceRecord) {
    const { date } = record;
    if (selfParticipant?.id !== record.participantId || saving || (viewerLockApplies && isSelfAttendanceLocked(date, new Date()))) return;
    if (!window.confirm(`${formatDate(date)}の出欠登録を取り消しますか？`)) return;
    setSaving(true);
    setSaveError("");
    setNotice("");
    try {
      await cancelProjectAttendanceRecord(projectId, record);
      const attendanceItems = await getProjectAttendanceRecords(projectId);
      setRecords(attendanceItems);
      const current = buildAttendanceDrafts(days, selfParticipant.id, attendanceItems);
      setDrafts((previous) => ({ ...previous, [date]: current[date] }));
      setNotice("出欠登録を取り消しました。");
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "出欠登録を取り消せませんでした。");
    } finally {
      setSaving(false);
    }
  }

  async function saveAll() {
    if (!profile || !selfParticipant || !selfParticipant.active || !selfParticipant.attendanceTarget || saving) return;
    setSaving(true);
    setSaveError("");
    setNotice("");
    try {
      const now = new Date();
      const editableDays = viewerLockApplies
        ? days.filter((day) => !isSelfAttendanceLocked(day.date, now))
        : days;
      const inputs = getChangedAttendanceInputs(editableDays, selfParticipant.id, drafts, records);
      if (inputs.length === 0) {
        setNotice("保存する変更はありません");
        return;
      }
      await upsertProjectAttendanceRecords(projectId, inputs, profile.uid);
      const attendanceItems = await getProjectAttendanceRecords(projectId);
      setRecords(attendanceItems);
      setDrafts(buildAttendanceDrafts(days, selfParticipant.id, attendanceItems));
      setNotice(`${inputs.length}日分の出欠を保存しました`);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "出欠を保存できませんでした");
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <RehearsalSectionNavigation projectId={projectId} />
      <main className={styles.page}>
      <header className={styles.header}>
        <div><Link href={`/projects/${projectId}`}>← 公演トップ</Link><p>ATTENDANCE</p><h1>出欠入力</h1></div>
        <Link className={styles.manageLink} href={`/projects/${projectId}/attendance/manage`}>全体出欠</Link>
      </header>

      {loadError && <p className={styles.error} role="alert">{loadError} <button type="button" onClick={() => void load()}>再読み込み</button></p>}
      {loading ? <p className={styles.empty}>読み込み中…</p> : <>
        <section className={styles.selfSection} aria-labelledby="self-attendance-title">
          <div className={styles.sectionHeading}><div><p>MY ATTENDANCE</p><h2 id="self-attendance-title">自分の出欠予定</h2></div>{selfParticipant?.active && selfParticipant.attendanceTarget && days.length > 0 && <button type="button" disabled={saving || !hasEditableDay} onClick={() => void saveAll()}>{saving ? "保存中…" : "まとめて保存"}</button>}</div>
          {!selfParticipant ? <p className={styles.guidance}>あなたのアカウントは参加者情報とまだ紐付けられていません。制作担当者にアカウント紐付けを依頼してください。</p>
            : !selfParticipant.active ? <p className={styles.guidance}>関係者情報が終了済みのため、現在は出欠を入力できません。</p>
              : !selfParticipant.attendanceTarget ? <p className={styles.guidance}>現在、出欠管理の対象外です。稽古スケジュールは引き続き確認できます。</p>
                : days.length === 0 ? <p className={styles.empty}>{allFutureDays.length === 0
                  ? "今後の稽古予定はありません。"
                  : selfParticipant.rehearsalParticipationTypes.length === 0
                    ? "出欠対象となる稽古が設定されていません。関係者管理で「参加する稽古」を設定してください。"
                    : "回答対象となる今後の稽古予定はありません。"}</p>
                  : <>{participationMode === "optional_staff" && <p className={styles.optionalNote}>スタッフとして全日程を確認できます。未入力の日は「参加予定なし」として扱われます。</p>}<div className={styles.cards}>{days.map((day) => {
                  const draft = drafts[day.date] ?? { status: null, availableFrom: null, availableUntil: null, publicNote: "" };
                  const emptyLabel = participationMode === "optional_staff" ? "参加予定なし" : "未回答";
                  const locked = viewerLockApplies && isSelfAttendanceLocked(day.date, currentTime);
                  const savedRecord = records.find((record) => record.date === day.date && record.participantId === selfParticipant?.id);
                  return <article className={styles.card} data-locked={locked} data-status={draft.status ?? (participationMode === "optional_staff" ? "optional" : "unanswered")} key={day.date}>
                    <div className={styles.cardHeader}><div><h3>{formatDate(day.date)}</h3><span>{draft.status ? STATUS_LABELS[draft.status] : emptyLabel}</span></div><ul>{day.rehearsals.map((rehearsal) => <li key={rehearsal.id}>{formatRehearsalDayItem(rehearsal)}{rehearsal.venue ? ` / ${rehearsal.venue}` : ""}</li>)}</ul></div>
                    {viewerLockApplies && <div className={styles.deadline}><span>変更期限：{formatDate(getAttendanceLastEditableDate(day.date))}</span>{locked && <strong>10日前を過ぎたため変更できません。<br />変更が必要な場合は、制作担当者へLINE等でご連絡ください。</strong>}</div>}
                    <div className={styles.statusOptions} aria-label={`${formatDate(day.date)}の出欠`}>{STATUS_OPTIONS.map((option) => <button type="button" disabled={locked} data-selected={draft.status === option.value} key={option.value} onClick={() => selectStatus(day.date, option.value)}><b>{option.mark}</b>{option.label}</button>)}</div>
                    {draft.status === "attending" && <div className={styles.timeFields}>
                      <label><span>参加可能時間</span><input disabled={locked} type="time" value={draft.availableFrom ?? ""} onChange={(event) => patchDraft(day.date, { availableFrom: event.target.value || null })} /></label><span>〜</span><label><span className={styles.visuallyHidden}>終了時刻</span><input disabled={locked} type="time" value={draft.availableUntil ?? ""} onChange={(event) => patchDraft(day.date, { availableUntil: event.target.value || null })} /></label>
                      <button type="button" disabled={locked || !day.fullTimeRange} onClick={() => day.fullTimeRange && patchDraft(day.date, { availableFrom: day.fullTimeRange.from, availableUntil: day.fullTimeRange.until })}>その日の全時間参加</button>
                      {!day.fullTimeRange && <small>終了時刻未設定の稽古があるため自動入力できません。</small>}
                    </div>}
                    <label className={styles.noteField}><span>公開備考</span><textarea disabled={locked || draft.status === null} maxLength={2000} rows={2} value={draft.publicNote} onChange={(event) => patchDraft(day.date, { publicNote: event.target.value })} placeholder={draft.status === null ? "先に出欠を選択してください" : "参加者全員に公開されます"} /></label>
                    {!locked && draft.status === null && <small className={styles.noteHint}>参加・不参加・未定を選択すると備考を入力できます。</small>}
                    {!locked && savedRecord && (
                      <button type="button" className="min-h-11 px-2 text-sm underline" disabled={saving} onClick={() => void cancelAttendance(savedRecord)}>出欠登録を取り消す</button>
                    )}
                  </article>;
                })}</div></>}
          {notice && <p className={styles.success} role="status">{notice}</p>}
          {saveError && <p className={styles.error} role="alert">{saveError}</p>}
        </section>
      </>}
      </main>
    </>
  );
}
