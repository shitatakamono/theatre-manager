"use client";

import { useEffect, useState, type FormEvent } from "react";
import { doc, onSnapshot } from "firebase/firestore";
import { auth, db } from "@/lib/firebase";
import {
  driveFolderUrl, type DriveAssetItem, type DriveAudience, type DriveFolderRecord, type DriveItemPage,
} from "@/lib/drive-shared-assets";
import { useProjectAccess } from "../ProjectAccess";
import styles from "./production-assets.module.css";

type Folder = DriveFolderRecord & { approved: boolean };
type RequestDrive = <T>(body: object, signal?: AbortSignal) => Promise<T>;
type Crumb = Pick<DriveAssetItem, "id" | "name">;

const audiences = { editors: "管理者・編集者のみ", members: "公演参加者全員" };
const formatDate = new Intl.DateTimeFormat("ja-JP", {
  dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Tokyo",
});

function failure(error: unknown) {
  return error instanceof Error ? error.message : "Googleドライブに接続できませんでした。";
}

export default function DriveFoldersPanel({ projectId }: { projectId: string }) {
  const { actor, role, legacyAccess } = useProjectAccess();
  return <section className={styles.drivePanel} aria-labelledby="drive-folders">
    <h2 id="drive-folders">連携フォルダ</h2>
    <p>SeisakuBoardでの閲覧範囲と、Googleドライブの共有権限は別です。ファイルを開くにはGoogleドライブ側の権限も必要です。</p>
    {actor.uid && !legacyAccess
      ? <MemberFolders key={JSON.stringify([projectId, actor.uid, role])} projectId={projectId} uid={actor.uid} />
      : <p>連携フォルダを利用するには、公演への参加登録が必要です。</p>}
  </section>;
}

function MemberFolders({ projectId, uid }: { projectId: string; uid: string }) {
  const [access, setAccess] = useState<string | null>(null);
  const [isMember, setIsMember] = useState(false);
  useEffect(() => {
    const stopProject = onSnapshot(doc(db, "projects", projectId), { includeMetadataChanges: true }, snapshot => {
      const uids: unknown = snapshot.data()?.memberUids;
      setIsMember(!snapshot.metadata.fromCache && Array.isArray(uids) && uids.includes(uid));
    }, () => setIsMember(false));
    const stopMember = onSnapshot(doc(db, "projects", projectId, "members", uid), { includeMetadataChanges: true }, snapshot => {
      const role = snapshot.data()?.role;
      setAccess(!snapshot.metadata.fromCache && ["owner", "editor", "viewer"].includes(role) ? role : null);
    }, () => setAccess(null));
    return () => { stopProject(); stopMember(); };
  }, [projectId, uid]);
  return isMember && access
    ? <FolderDirectory key={access} projectId={projectId} uid={uid} owner={access === "owner"} />
    : <p role="status">公演のアクセス権限を確認できると連携フォルダを表示します。</p>;
}

function FolderDirectory({ projectId, uid, owner }: { projectId: string; uid: string; owner: boolean }) {
  const [folders, setFolders] = useState<Folder[] | null>(null);
  const [selection, setSelection] = useState("");
  const [edit, setEdit] = useState<Folder | "new" | null>(null);
  const [version, setVersion] = useState(0);
  const [error, setError] = useState("");
  const [denied, setDenied] = useState(false);

  const drive = useState<RequestDrive>(() => async (body: object, signal?: AbortSignal) => {
    const user = auth.currentUser;
    if (user?.uid !== uid) throw Error("ログイン状態を確認してください。");
    const token = await user.getIdToken();
    if (auth.currentUser?.uid !== uid) throw Error("ログイン状態を確認してください。");
    const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/drive-folders`, {
      method: "POST", cache: "no-store", signal,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    const result = await response.json().catch(() => null);
    if (auth.currentUser?.uid !== uid) throw Error("ログイン状態を確認してください。");
    if ([401, 403].includes(response.status) && ["unauthenticated", "forbidden"].includes(result?.code)) {
      setDenied(true);
    }
    if (!response.ok || !result) throw Error(result?.message ?? "Googleドライブに接続できませんでした。");
    return result;
  })[0];

  function reload() {
    setFolders(null); setError(""); setDenied(false); setVersion(value => value + 1);
  }

  useEffect(() => {
    const controller = new AbortController();
    void drive<{ folders: Folder[] }>({ action: "folders" }, controller.signal).then(result => {
      if (!controller.signal.aborted) setFolders(result.folders);
    }).catch(caught => {
      if (!controller.signal.aborted) setError(failure(caught));
    });
    return () => controller.abort();
  }, [drive, version]);

  useEffect(() => {
    function refreshAfterReturn() {
      if (document.visibilityState !== "visible") return;
      setFolders(null); setError(""); setDenied(false); setVersion(value => value + 1);
    }
    document.addEventListener("visibilitychange", refreshAfterReturn);
    return () => document.removeEventListener("visibilitychange", refreshAfterReturn);
  }, []);

  const current = folders?.find(folder => folder.id === selection) ?? folders?.find(folder => folder.approved);
  if (denied) return <div><p role="alert">連携フォルダの閲覧権限を確認できませんでした。</p>
    <button type="button" onClick={reload}>再確認</button></div>;

  return <>
    <div className={styles.driveActions}>
      <button type="button" onClick={reload}>フォルダ一覧を更新</button>
      {owner && <button type="button" onClick={() => setEdit("new")}>＋ フォルダを登録</button>}
    </div>
    {owner && edit && <FolderEditor key={edit === "new" ? edit : edit.revision}
      folder={edit === "new" ? null : edit} drive={drive} close={() => setEdit(null)}
      saved={() => { setEdit(null); reload(); }} />}
    {error ? <p className={styles.error} role="alert">{error}</p>
      : !folders ? <p role="status">連携フォルダを読み込み中…</p>
      : !folders.length ? <p>表示できる連携フォルダはありません。</p>
      : <>
        <ul className={styles.driveFolders}>{folders.map(folder => <li key={folder.id}>
          <button type="button" aria-pressed={folder.id === current?.id} disabled={!folder.approved} onClick={() => setSelection(folder.id)}>
            {folder.name}<small>{folder.approved ? audiences[folder.audience] : "承認されていません"}</small>
          </button>
          {owner && <button type="button" aria-label={`${folder.name}を編集`} onClick={() => setEdit(folder)}>編集</button>}
        </li>)}</ul>
        {current && <FolderItems key={current.revision} folder={current} drive={drive} />}
      </>}
  </>;
}

function FolderEditor({ folder, drive, close, saved }: {
  folder: Folder | null; drive: RequestDrive; close: () => void; saved: () => void;
}) {
  const [audience, setAudience] = useState<DriveAudience>(folder?.audience ?? "editors");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function change(body: object) {
    setBusy(true); setError("");
    try { await drive(body); saved(); }
    catch (caught) { setError(failure(caught)); }
    finally { setBusy(false); }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void change({
      action: "save", name: data.get("name"), url: data.get("url"), audience,
      previousId: folder?.id, previousRevision: folder?.revision,
    });
  }

  return <form className={styles.driveEditor} onSubmit={save}>
    <h3>{folder ? "連携フォルダを編集" : "連携フォルダを登録"}</h3>
    <p>管理者がこの公演用に事前承認したフォルダのURLを入力してください。</p>
    <label>表示名称<input name="name" required maxLength={120} defaultValue={folder?.name} /></label>
    <label>GoogleドライブのフォルダURL<input name="url" type="url" required maxLength={2048}
      defaultValue={folder ? driveFolderUrl(folder.id) : undefined} /></label>
    <label>閲覧範囲<select value={audience} onChange={event => setAudience(event.target.value === "members" ? "members" : "editors")}>
      <option value="editors">{audiences.editors}</option>
      <option value="members">{audiences.members}</option>
    </select></label>
    {error && <p className={styles.error} role="alert">{error}</p>}
    <div className={styles.driveActions}>
      <button type="submit" disabled={busy}>{busy ? "処理中…" : "接続を確認して保存"}</button>
      <button type="button" disabled={busy} onClick={close}>キャンセル</button>
      {folder && <button type="button" disabled={busy} onClick={() => {
        if (window.confirm("連携を解除しますか？ Googleドライブの共有設定や実ファイルは変更されません。")) {
          void change({ action: "remove", id: folder.id, revision: folder.revision });
        }
      }}>連携を解除</button>}
    </div>
  </form>;
}

function FolderItems({ folder, drive }: { folder: Folder; drive: RequestDrive }) {
  const [path, setPath] = useState<Crumb[]>([]);
  const [revision, setRevision] = useState(0);
  return <div className={styles.driveContents}>
    <div className={styles.driveActions}>
      <button type="button" onClick={() => setPath([])}>{folder.name}</button>
      {path.map((crumb, i) => <button type="button" key={crumb.id} onClick={() => setPath(path.slice(0, i + 1))}>{crumb.name}</button>)}
      <button type="button" onClick={() => setRevision(value => value + 1)}>内容を更新</button>
    </div>
    <FileList key={JSON.stringify([revision, path.map(crumb => crumb.id)])}
      folder={folder} path={path} drive={drive} open={item => setPath([...path, item])} />
  </div>;
}

function FileList({ folder, path, drive, open }: {
  folder: Folder; path: Crumb[]; drive: RequestDrive; open: (item: Crumb) => void;
}) {
  const [page, setPage] = useState<DriveItemPage | null>(null);
  const [cursor, setCursor] = useState<string>();
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    void drive<DriveItemPage>({ action: "items", id: folder.id, path: path.map(item => item.id), cursor }, controller.signal)
      .then(result => {
        if (controller.signal.aborted) return;
        setPage(previous => cursor && previous
          ? { ...result, items: [...previous.items, ...result.items.filter(item => !previous.items.some(old => old.id === item.id))] }
          : result);
        setLoading(false);
      }).catch(caught => {
        if (controller.signal.aborted) return;
        setPage(null); setError(failure(caught)); setLoading(false);
      });
    return () => controller.abort();
  }, [drive, folder.id, path, cursor]);

  return <div aria-busy={loading}>
    {error && <p className={styles.error} role="alert">{error}</p>}
    {page && !page.items.length && !page.nextCursor && <p>このフォルダは空です。</p>}
    {page && page.items.length > 0 && <ul className={styles.driveFiles}>{page.items.map(item => <li key={item.id}>
      <div>{item.folder && path.length < 8 ? <button type="button" onClick={() => open(item)}>{item.name}</button>
        : item.webViewLink ? <a href={item.webViewLink} target="_blank" rel="noopener noreferrer">{item.name} ↗</a>
        : <strong>{item.name}</strong>}</div>
      <small>{item.folder ? "フォルダ" : item.mimeType}{item.modifiedTime && ` ・ ${formatDate.format(new Date(item.modifiedTime))}`}
        {item.folder && item.webViewLink && <> ・ <a href={item.webViewLink} target="_blank" rel="noopener noreferrer">Driveで開く ↗</a></>}
      </small>
    </li>)}</ul>}
    {loading && <p role="status">内容を読み込み中…</p>}
    {page?.nextCursor && <button type="button" disabled={loading} onClick={() => {
      setLoading(true); setCursor(page.nextCursor ?? undefined);
    }}>さらに表示</button>}
  </div>;
}
