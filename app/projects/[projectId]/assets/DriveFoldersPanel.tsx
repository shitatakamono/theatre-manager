"use client";

import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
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

const iconPaths = {
  folder: "M2.5 7V5a2 2 0 0 1 2-2h5l2 3h8a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-15a2 2 0 0 1-2-2V7Zm0 2h19",
  file: "M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6",
  image: "M3 4h18v16H3zM3 17l5-5 4 4 3-3 6 6M15 9h.01",
  video: "M3 5h18v14H3zM10 9l5 3-5 3z",
  audio: "M10 18V5l10-2v13M10 7l10-2M10 18a3 2 0 1 1-6 0 3 2 0 0 1 6 0Zm10-2a3 2 0 1 1-6 0 3 2 0 0 1 6 0Z",
  sheet: "M4 4h16v16H4zM4 9h16m-16 5h16M10 9v11",
  users: "M15 20v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2m18 0v-2a4 4 0 0 0-3-4m-5-7a4 4 0 1 1-8 0 4 4 0 0 1 8 0Zm3-4a4 4 0 0 1 0 8",
  lock: "M5 10h14v10H5zm3 0V7a4 4 0 0 1 8 0v3m-4 4v2",
  pencil: "m14 5 5 5M4 20l5-1 11-11a2 2 0 0 0-5-5L4 14z",
  refresh: "M20 10a8 8 0 0 0-14-4L3 9m0-5v5h5m-4 5a8 8 0 0 0 14 4l3-3m0 5v-5h-5",
  plus: "M12 5v14M5 12h14",
  chevron: "m9 6 6 6-6 6",
  external: "M13 4h7v7m0-7-9 9m7 0v7H4V6h7",
};

function Icon({ name }: { name: keyof typeof iconPaths }) {
  return <svg className={styles.driveIcon} viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d={iconPaths[name]} />
  </svg>;
}

function fileKind(item: DriveAssetItem): { icon: keyof typeof iconPaths; label: string } {
  if (item.folder) return { icon: "folder", label: "フォルダ" };
  const mime = item.mimeType;
  if (mime.startsWith("image/")) return { icon: "image", label: "画像" };
  if (mime.startsWith("video/")) return { icon: "video", label: "動画" };
  if (mime.startsWith("audio/")) return { icon: "audio", label: "音声" };
  if (mime.includes("spreadsheet") || mime === "text/csv") return { icon: "sheet", label: "表計算" };
  if (mime === "application/pdf") return { icon: "file", label: "PDF" };
  if (mime.includes("presentation")) return { icon: "file", label: "プレゼンテーション" };
  if (mime.includes("document") || mime === "text/plain") return { icon: "file", label: "文書" };
  return { icon: "file", label: "ファイル" };
}

function failure(error: unknown) {
  return error instanceof Error ? error.message : "Googleドライブに接続できませんでした。";
}

export default function DriveFoldersPanel({ projectId }: { projectId: string }) {
  const { actor, role, legacyAccess } = useProjectAccess();
  return <section className={styles.drivePanel} aria-labelledby="drive-folders">
    {actor.uid && !legacyAccess
      ? <MemberFolders key={JSON.stringify([projectId, actor.uid, role])} projectId={projectId} uid={actor.uid} />
      : <><DriveHeader /><p>連携フォルダを利用するには、公演への参加登録が必要です。</p></>}
  </section>;
}

function DriveHeader({ actions }: { actions?: ReactNode }) {
  return <header className={styles.driveHeader}>
    <div>
      <h2 id="drive-folders">連携フォルダ</h2>
      <p>SeisakuBoardでの閲覧範囲と、Googleドライブの共有権限は別です。ファイルを開くにはGoogleドライブ側の権限も必要です。</p>
    </div>
    {actions && <div className={styles.driveActions}>{actions}</div>}
  </header>;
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
    : <><DriveHeader /><p role="status">公演のアクセス権限を確認できると連携フォルダを表示します。</p></>;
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
  if (denied) return <><DriveHeader /><p className={styles.error} role="alert">連携フォルダの閲覧権限を確認できませんでした。</p>
    <button className={styles.driveSecondary} type="button" onClick={reload}><Icon name="refresh" />再確認</button></>;

  return <>
    <DriveHeader actions={<>
      <button className={styles.driveSecondary} type="button" onClick={reload}><Icon name="refresh" />フォルダ一覧を更新</button>
      {owner && <button className={styles.drivePrimary} type="button" onClick={() => setEdit("new")}><Icon name="plus" />フォルダを登録</button>}
    </>} />
    {owner && edit && <FolderEditor key={edit === "new" ? edit : edit.revision}
      folder={edit === "new" ? null : edit} drive={drive} close={() => setEdit(null)}
      saved={() => { setEdit(null); reload(); }} />}
    {error ? <p className={styles.error} role="alert">{error}</p>
      : !folders ? <p role="status">連携フォルダを読み込み中…</p>
      : !folders.length ? <div className={styles.driveEmpty}><Icon name="folder" /><p>表示できる連携フォルダはありません。</p></div>
      : <div className={styles.driveLayout}>
        <section className={styles.driveSidebar} aria-labelledby="registered-drive-folders">
          <h3 id="registered-drive-folders">登録済みフォルダ</h3>
          <ul className={styles.driveFolders}>{folders.map(folder => <li key={folder.id} data-selected={folder.id === current?.id}>
            <button className={styles.driveFolderChoice} type="button" aria-pressed={folder.id === current?.id}
              disabled={!folder.approved} onClick={() => setSelection(folder.id)}>
              <Icon name="folder" />
              <span><strong>{folder.name}</strong>
                <small><Icon name={folder.approved && folder.audience === "members" ? "users" : "lock"} />
                  {folder.approved ? audiences[folder.audience] : "承認されていません"}</small>
              </span>
            </button>
            {owner && <button className={styles.driveEdit} type="button" aria-label={`${folder.name}を編集`}
              onClick={() => setEdit(folder)}><Icon name="pencil" />編集</button>}
          </li>)}</ul>
        </section>
        {current ? <FolderItems key={current.revision} folder={current} drive={drive} />
          : <div className={styles.driveEmpty}><Icon name="folder" /><p>利用できる連携フォルダはありません。</p></div>}
      </div>}
  </>;
}

function FolderEditor({ folder, drive, close, saved }: {
  folder: Folder | null; drive: RequestDrive; close: () => void; saved: () => void;
}) {
  const [audience, setAudience] = useState<DriveAudience>(folder?.audience ?? "editors");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const nameInput = useRef<HTMLInputElement>(null);
  useEffect(() => { nameInput.current?.focus(); }, []);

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
    <label>表示名称<input ref={nameInput} name="name" required maxLength={120} defaultValue={folder?.name} /></label>
    <label>GoogleドライブのフォルダURL<input name="url" type="url" required maxLength={2048}
      defaultValue={folder ? driveFolderUrl(folder.id) : undefined} /></label>
    <label>閲覧範囲<select value={audience} onChange={event => setAudience(event.target.value === "members" ? "members" : "editors")}>
      <option value="editors">{audiences.editors}</option>
      <option value="members">{audiences.members}</option>
    </select></label>
    {error && <p className={styles.error} role="alert">{error}</p>}
    <div className={styles.driveActions}>
      <button className={styles.drivePrimary} type="submit" disabled={busy}>{busy ? "処理中…" : "接続を確認して保存"}</button>
      <button className={styles.driveSecondary} type="button" disabled={busy} onClick={close}>キャンセル</button>
      {folder && <button className={styles.driveUnlink} type="button" disabled={busy} onClick={() => {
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
  return <section className={styles.driveContents} aria-labelledby="drive-current-folder">
    <header className={styles.driveContentsHeader}>
      <h3 id="drive-current-folder"><Icon name="folder" /><span>{path.at(-1)?.name ?? folder.name}</span></h3>
      <button className={styles.driveSecondary} type="button" onClick={() => setRevision(value => value + 1)}><Icon name="refresh" />内容を更新</button>
    </header>
    {path.length > 0 && <nav className={styles.driveBreadcrumb} aria-label="フォルダの階層">
      <ol>
        <li><button type="button" onClick={() => setPath([])}>{folder.name}</button></li>
        {path.map((crumb, i) => <li key={crumb.id}><Icon name="chevron" />
          {i === path.length - 1 ? <span aria-current="location">{crumb.name}</span>
            : <button type="button" onClick={() => setPath(path.slice(0, i + 1))}>{crumb.name}</button>}
        </li>)}
      </ol>
    </nav>}
    <FileList key={JSON.stringify([revision, path.map(crumb => crumb.id)])}
      folder={folder} path={path} drive={drive} open={item => setPath([...path, item])} />
  </section>;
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
    {page && !page.items.length && !page.nextCursor && <div className={styles.driveEmpty}><Icon name="folder" /><p>このフォルダにはまだ資料がありません。</p></div>}
    {page && page.items.length > 0 && <ul className={styles.driveFiles}>{page.items.map(item => {
      const kind = fileKind(item);
      const canOpen = item.folder && path.length < 8;
      const label = <span className={styles.driveFileLabel}>
        <strong>{item.name}</strong>
        <small>{kind.label}{item.modifiedTime && <> <span aria-hidden="true">·</span> <time dateTime={item.modifiedTime}>{formatDate.format(new Date(item.modifiedTime))}</time></>}</small>
      </span>;
      return <li key={item.id}>
        <span className={styles.driveFileIcon}><Icon name={kind.icon} /></span>
        {canOpen ? <button className={styles.driveFileName} type="button" aria-label={item.name} onClick={() => open(item)}>{label}<Icon name="chevron" /></button>
          : item.webViewLink ? <a className={styles.driveFileName} href={item.webViewLink} aria-label={item.name} target="_blank" rel="noopener noreferrer">
            {label}<Icon name="external" /></a>
            : <div className={styles.driveFileName}>{label}</div>}
        {canOpen && item.webViewLink && <a className={styles.driveFolderExternal} href={item.webViewLink} target="_blank" rel="noopener noreferrer"
          aria-label={`${item.name}をGoogleドライブで開く`}><Icon name="external" /><span>Driveで開く</span></a>}
      </li>;
    })}</ul>}
    {loading && <p className={styles.driveLoading} role="status">内容を読み込み中…</p>}
    {page?.nextCursor && <button className={`${styles.driveSecondary} ${styles.driveMore}`} type="button" disabled={loading} onClick={() => {
      setLoading(true); setCursor(page.nextCursor ?? undefined);
    }}>さらに表示</button>}
  </div>;
}
