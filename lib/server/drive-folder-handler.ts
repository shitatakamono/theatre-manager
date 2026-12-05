import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { extractDriveFolderId, isDriveId, type DriveFolderRecord } from "../drive-shared-assets.ts";
import { isDocumentId } from "../organizations.ts";
import { DriveMetadataError, MAX_DRIVE_DEPTH, type DriveMetadata } from "./drive-metadata.ts";

export type DriveProjectRole = "owner" | "editor" | "viewer";
type Mutation =
  | { kind: "save"; record: DriveFolderRecord; previousId?: string; previousRevision?: string }
  | { kind: "remove"; id: string; revision: string };

export type DriveFolderStore = {
  role: (project: string, uid: string) => Promise<DriveProjectRole | null>;
  all: (project: string) => Promise<DriveFolderRecord[]>;
  get: (project: string, id: string) => Promise<DriveFolderRecord | null>;
  mutate: (project: string, uid: string, change: Mutation) => Promise<"ok" | "conflict" | "forbidden" | "limit">;
};

export function approvedDriveFolders(raw: string | undefined, projectId: string, otherProjects = false): ReadonlySet<string> {
  if (!raw) return new Set();
  const config: unknown = JSON.parse(raw);
  if (!config || typeof config !== "object" || Array.isArray(config)) throw Error("Invalid Drive approval config");
  const previouslySeen = new Set<string>();
  const approved: string[] = [];
  for (const [project, ids] of Object.entries(config)) {
    if (!isDocumentId(project) || !Array.isArray(ids) || ids.length > 20) throw Error("Invalid Drive approval config");
    for (const id of ids) {
      if (!isDriveId(id) || previouslySeen.has(id)) throw Error("Invalid or duplicate Drive approval");
      previouslySeen.add(id);
    }
    if ((project === projectId) !== otherProjects) approved.push(...ids);
  }
  return new Set(approved);
}

function response(status: number, data: object) {
  return Response.json(data, { status, headers: {
    "Cache-Control": "private, no-store",
    "Vercel-CDN-Cache-Control": "no-store",
    Vary: "Authorization",
  } });
}

const rejected = {
  unauthenticated: [401, "ログインしてください。"],
  forbidden: [403, "この公演またはフォルダを利用する権限がありません。"],
  bad_request: [400, "入力内容を確認してください。"],
  not_approved: [403, "このフォルダは公演に承認されていません。管理者に確認してください。"],
  not_accessible: [404, "Driveフォルダが見つからないか、共有が解除されています。共有設定を確認してください。"],
  conflict: [409, "別の画面で設定が変更されました。最新の状態を確認してください。"],
  limit: [409, "登録できるフォルダは公演ごとに20件までです。"],
  unavailable: [503, "Googleドライブに接続できませんでした。時間をおいて再試行してください。"],
} as const;

function reject(code: keyof typeof rejected) {
  const [status, message] = rejected[code];
  return response(status, { code, message });
}

function encodeCursor(page: string, context: string, secret: string, now: number) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", createHash("sha256").update(secret).digest(), iv);
  cipher.setAAD(Buffer.from(context));
  const body = Buffer.concat([cipher.update(JSON.stringify([page, now + 10 * 60_000])), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString("base64url");
}

function readCursor(cursor: unknown, context: string, secret: string, now: number) {
  if (typeof cursor !== "string" || cursor.length > 6000 ||
      !/^[A-Za-z0-9_-]{39,}$/.test(cursor)) return null;
  try {
    const data = Buffer.from(cursor, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", createHash("sha256").update(secret).digest(), data.subarray(0, 12));
    decipher.setAAD(Buffer.from(context));
    decipher.setAuthTag(data.subarray(12, 28));
    const [page, expires] = JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString("utf8"));
    return typeof page === "string" && page.length <= 2048 &&
      typeof expires === "number" && expires > now ? page : null;
  } catch {
    return null;
  }
}

function canView(role: DriveProjectRole, folder: DriveFolderRecord) {
  return folder.audience === "members" || role === "owner" || role === "editor";
}

export function createDriveFolderHandler(deps: {
  verify: (token: string) => Promise<string>;
  store: DriveFolderStore;
  approved: (project: string) => ReadonlySet<string>;
  drive: (request: Request, project: string) => DriveMetadata;
  cursorSecret?: string;
  now?: () => number;
}) {
  return async (request: Request, project: string) => {
    const token = request.headers.get("authorization")?.match(/^Bearer ([^\s]+)$/i)?.[1];
    if (!token || token.length > 16_384) return reject("unauthenticated");
    const uid = await deps.verify(token).catch(() => null);
    if (!isDocumentId(uid)) return reject("unauthenticated");
    if (!isDocumentId(project)) return reject("bad_request");
    try {
      const role = await deps.store.role(project, uid);
      if (!role) return reject("forbidden");
      const raw = await request.text();
      if (raw.length > 12_000) return reject("bad_request");
      let input;
      try { input = JSON.parse(raw); } catch { return reject("bad_request"); }
      if (!input || typeof input !== "object" || Array.isArray(input)) return reject("bad_request");
      const approved = deps.approved(project);
      if (input.action === "folders") {
        const folders = (await deps.store.all(project)).filter(folder =>
          role === "owner" || (approved.has(folder.id) && canView(role, folder)));
        if (await deps.store.role(project, uid) !== role) return reject("forbidden");
        return response(200, { folders: folders.map(folder => ({ ...folder, approved: approved.has(folder.id) })) });
      }
      if (input.action === "items") {
        const { id, path = [], cursor } = input;
        if (!isDriveId(id) || !Array.isArray(path) || path.length > MAX_DRIVE_DEPTH || !path.every(isDriveId)) {
          return reject("bad_request");
        }
        const record = await deps.store.get(project, id);
        if (!record || !canView(role, record)) return reject("forbidden");
        if (!approved.has(id)) return reject("not_approved");
        const secret = deps.cursorSecret;
        if (!secret || secret.length < 32) return reject("unavailable");
        const context = JSON.stringify([project, uid, role, id, record.revision, path]);
        const now = deps.now?.() ?? Date.now();
        const page = cursor === undefined ? undefined : readCursor(cursor, context, secret, now);
        if (page === null) return reject("bad_request");
        const result = await deps.drive(request, project).list(id, path, page);
        const [currentRole, currentFolder] = await Promise.all([
          deps.store.role(project, uid), deps.store.get(project, id),
        ]);
        if (!currentRole || currentRole !== role || !currentFolder || currentFolder.revision !== record.revision ||
            !canView(currentRole, currentFolder) || !deps.approved(project).has(id)) return reject("forbidden");
        return response(200, { items: result.items, nextCursor: result.nextToken
          ? encodeCursor(result.nextToken, context, secret, now) : null });
      }
      if (input.action !== "save" && input.action !== "remove") return reject("bad_request");
      if (role !== "owner") return reject("forbidden");
      let change: Mutation;
      if (input.action === "remove") {
        if (!isDriveId(input.id) || typeof input.revision !== "string") return reject("bad_request");
        change = { kind: "remove", id: input.id, revision: input.revision };
      } else {
        const id = extractDriveFolderId(input.url);
        const name = typeof input.name === "string" ? input.name.trim() : "";
        const audience = input.audience ?? "editors";
        if (!id || !name || name.length > 120 || (audience !== "members" && audience !== "editors") ||
            (input.previousId !== undefined && (!isDriveId(input.previousId) || typeof input.previousRevision !== "string"))) {
          return reject("bad_request");
        }
        if (!approved.has(id)) return reject("not_approved");
        await deps.drive(request, project).verifyFolder(id);
        change = { kind: "save", record: { id, name, audience, revision: randomUUID() },
          previousId: input.previousId, previousRevision: input.previousRevision };
      }
      const result = await deps.store.mutate(project, uid, change);
      return result === "ok" ? response(200, { ok: true }) : reject(result);
    } catch (error) {
      if (error instanceof DriveMetadataError) {
        return reject(error.code === "outside_root" ? "forbidden" : error.code);
      }
      return reject("unavailable");
    }
  };
}
