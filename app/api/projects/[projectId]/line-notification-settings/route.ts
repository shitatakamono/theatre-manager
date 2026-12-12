import { adminAuth, adminDb } from "@/lib/server/firebase-admin";
import {
  parseProjectLineSettings, projectLineSettings, ProjectLineSettingsError, validProjectLineId,
} from "@/lib/server/project-line-settings";

export const runtime = "nodejs";

function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

async function handle(request: Request, context: { params: Promise<{ projectId: string }> }) {
  const token = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  const user = token ? await adminAuth.verifyIdToken(token).catch(() => null) : null;
  if (!user) return json({ error: "ログインが必要です。" }, 401);
  const { projectId } = await context.params;
  if (!validProjectLineId(projectId)) return json({ error: "公演情報が不正です。" }, 400);
  try {
    const next = request.method === "PUT" ? parseProjectLineSettings(await request.json().catch(() => null)) : undefined;
    return json(await projectLineSettings(adminDb, projectId, user.uid, next));
  } catch (error) {
    if (error instanceof ProjectLineSettingsError) return json({ error: error.message }, error.status);
    return json({ error: "LINE通知設定を確認できませんでした。" }, 500);
  }
}

export const GET = handle;
export const PUT = handle;
