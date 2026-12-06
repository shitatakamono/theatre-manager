import { adminAuth, adminDb } from "@/lib/server/firebase-admin";
import { parseShippingSettings, shippingSettings, ShippingSettingsError } from "@/lib/server/insertion-shipping-alert";

export const runtime = "nodejs";

type Context = { params: Promise<{ projectId: string }> };
function json(body: unknown, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

async function handle(request: Request, context: Context) {
  const bearer = request.headers.get("authorization")?.match(/^Bearer\s+(.+)$/i)?.[1];
  const auth = bearer ? await adminAuth.verifyIdToken(bearer).catch(() => null) : null;
  if (!auth) return json({ error: "ログインが必要です。" }, 401);
  try {
    const { projectId } = await context.params;
    if (!projectId || projectId === "." || projectId === ".." || projectId.includes("/") || projectId.length > 1500) {
      return json({ error: "公演情報が不正です。" }, 400);
    }
    const next = request.method === "PUT" ? parseShippingSettings(await request.json().catch(() => null)) : undefined;
    return json(await shippingSettings(adminDb, projectId, auth.uid, next));
  } catch (error) {
    if (error instanceof ShippingSettingsError) return json({ error: error.message }, error.status);
    return json({ error: "郵送期限通知の設定を確認できませんでした。" }, 500);
  }
}

export const GET = handle;
export const PUT = handle;
