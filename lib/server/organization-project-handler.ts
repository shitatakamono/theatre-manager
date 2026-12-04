import { OrganizationProjectError, type ProjectCreator } from "./organization-projects.ts";
import type { CreatableOrganization } from "../organizations.ts";

export function createOrganizationProjectHandlers(dependencies: {
  verifyIdToken: (token: string) => Promise<ProjectCreator>;
  list: (uid: string) => Promise<CreatableOrganization[]>;
  create: (creator: ProjectCreator, data: { title?: unknown; organizationId?: unknown }) => Promise<string>;
}) {
  function json(body: unknown, status: number) {
    return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
  }
  async function handle(request: Request, operation: (creator: ProjectCreator) => Promise<Response>) {
    const token = request.headers.get("authorization")?.match(/^Bearer\s+(\S+)$/i)?.[1];
    if (!token) return json({ error: "ログインが必要です" }, 401);
    let creator: ProjectCreator;
    try { creator = await dependencies.verifyIdToken(token); }
    catch { return json({ error: "認証情報を確認できませんでした" }, 401); }
    try { return await operation(creator); }
    catch (error) {
      if (error instanceof OrganizationProjectError) return json({ error: error.message }, error.status);
      return json({ error: "公演作成情報を処理できませんでした" }, 500);
    }
  }
  return {
    GET: (request: Request) => handle(request, async ({ uid }) =>
      json({ organizations: await dependencies.list(uid) }, 200)),
    POST: (request: Request) => handle(request, async (creator) => {
      const data: unknown = await request.json().catch(() => null);
      if (!data || typeof data !== "object" || Array.isArray(data)) return json({ error: "公演情報が不正です" }, 400);
      const { title, organizationId } = data as Record<string, unknown>;
      return json({ projectId: await dependencies.create(creator, { title, organizationId }) }, 201);
    }),
  };
}
