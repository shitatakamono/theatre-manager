import assert from "node:assert/strict";
import { test } from "node:test";
import { extractDriveFolderId } from "../lib/drive-shared-assets.ts";
import { approvedDriveFolders, createDriveFolderHandler } from "../lib/server/drive-folder-handler.ts";
import { createDriveMetadata, DriveMetadataError } from "../lib/server/drive-metadata.ts";

const root = "approved-root-id";
const child = "allowed-child-id";
const other = "different-project-folder";
const shortcut = "external-shortcut";
const file = "shared-file-id";
const folderMime = "application/vnd.google-apps.folder";
const provider = "projects/1234/locations/global/workloadIdentityPools/fixture/providers/vercel";
const config = JSON.stringify({ show: [root], sibling: [other] });

test("validates folder URLs and refuses ambiguous or cross-project approval", () => {
  assert.equal(extractDriveFolderId(`https://drive.google.com/drive/u/2/folders/${root}?usp=sharing`), root);
  for (const url of [root, `https://drive.google.com.evil.test/drive/folders/${root}`,
    `https://evil@drive.google.com/drive/folders/${root}`, `http://drive.google.com/drive/folders/${root}`]) {
    assert.equal(extractDriveFolderId(url), null);
  }
  assert.deepEqual([...approvedDriveFolders(config, "show")], [root]);
  assert.deepEqual([...approvedDriveFolders(config, "show", true)], [other]);
  assert.throws(() => approvedDriveFolders(JSON.stringify({ a: [root], b: [root] }), "a"));
});

test("the route permits only approved folders and rechecks access before returning metadata", async () => {
  const records = new Map([
    [root, { id: root, name: "Fixture", revision: "rev", audience: "editors" }],
    [other, { id: other, name: "stale", revision: "rev", audience: "members" }],
  ]);
  let revoke = false;
  let reads = 0;
  let now = 1000;
  const handler = createDriveFolderHandler({
    verify: async token => token,
    approved: project => approvedDriveFolders(config, project),
    store: {
      role: async (project, uid) => project === "show" && !revoke
        ? ({ owner: "owner", editor: "editor", second: "editor", viewer: "viewer" })[uid] ?? null : null,
      all: async () => [...records.values()], get: async (_, id) => records.get(id) ?? null,
      mutate: async (_, __, change) => { records.set(change.record.id, change.record); return "ok"; },
    },
    cursorSecret: "fixture secret used only in this test",
    now: () => now,
    drive: () => ({
      verifyFolder: async () => {},
      list: async (_, path, page) => {
        reads++;
        if (path.includes(child)) revoke = true;
        return { items: [], nextToken: page ? null : "upstream-secret-page-token" };
      },
    }),
  });
  const call = (uid, body, project = "show") => handler(new Request("https://app.test", {
    method: "POST", headers: uid ? { Authorization: `Bearer ${uid}` } : {},
    body: JSON.stringify(body),
  }), project);
  const list = { action: "items", id: root };
  assert.equal((await call(null, list)).status, 401);
  assert.equal((await call("editor", list, "sibling")).status, 403);
  assert.equal((await call("viewer", list)).status, 403);
  assert.equal((await call("owner", { ...list, id: other })).status, 403);
  assert.equal((await call("owner", { ...list, id: "not-registered" })).status, 403);
  assert.equal(reads, 0);
  const response = await call("editor", list);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.equal(response.headers.get("Vercel-CDN-Cache-Control"), "no-store");
  const { nextCursor: cursor } = await response.json();
  assert(!Buffer.from(cursor, "base64url").includes(Buffer.from("upstream-secret-page-token")));
  assert.equal((await call("second", { ...list, cursor })).status, 400);
  assert.equal((await call("editor", { ...list, cursor, path: [child] })).status, 400);
  assert.equal((await (await call("editor", { ...list, cursor })).json()).nextCursor, null);
  now += 600_001;
  assert.equal((await call("editor", { ...list, cursor })).status, 400);
  const save = { action: "save", name: "Test", url: `https://drive.google.com/drive/folders/${root}`, audience: "members" };
  for (const role of ["editor", "viewer"]) {
    assert.equal((await call(role, save)).status, 403);
    assert.equal((await call(role, { action: "remove", id: root, revision: "rev" })).status, 403);
  }
  assert.equal((await call("owner", { ...save, url: `https://drive.google.com/drive/folders/${other}` })).status, 403);
  assert.equal((await call("owner", save)).status, 200);
  assert.deepEqual((await (await call("viewer", { action: "folders" })).json()).folders.map(f => f.id), [root]);
  assert.equal((await call("viewer", list)).status, 200);
  assert.equal((await call("viewer", { ...list, path: [child] })).status, 403);
});

test("Drive requests are metadata-only, paginated, enforce ancestry, and reflect changes and sharing removal", async () => {
  let share = true;
  let outage = false;
  let files = [
    { id: child, name: "資料", mimeType: folderMime, modifiedTime: "2026-12-05T02:00:00Z",
      webViewLink: `https://drive.google.com/drive/folders/${child}` },
    { id: file, name: "Fixture.txt", mimeType: "text/plain", webViewLink: "https://example.test/not-drive" },
    { id: shortcut, name: "Shortcut", mimeType: "application/vnd.google-apps.shortcut" },
    { id: other, name: "Other project", mimeType: folderMime },
  ];
  const calls = [];
  const fetchRequest = async (target, init) => {
    const url = new URL(target);
    calls.push(url);
    assert.equal(init.cache, "no-store");
    assert.equal(init.redirect, "error");
    assert(init.signal instanceof AbortSignal);
    if (url.hostname === "sts.googleapis.com") {
      assert.equal(JSON.parse(init.body).subjectToken, "fixture-oidc");
      return Response.json({ access_token: "fixture-sts" });
    }
    if (url.hostname === "iamcredentials.googleapis.com") {
      assert.deepEqual(JSON.parse(init.body), {
        scope: ["https://www.googleapis.com/auth/drive.metadata.readonly"], lifetime: "600s",
      });
      return Response.json({ accessToken: "fixture-drive" });
    }
    assert.equal(init.method, "GET");
    assert.equal(url.searchParams.get("alt"), null);
    if (!share) return Response.json({}, { status: 404 });
    if (outage) return Response.json({}, { status: 503 });
    const id = url.pathname.split("/").at(-1);
    if (id !== "files") return Response.json({
      id, parents: id === child ? [root] : [], trashed: false, mimeType: id === shortcut
        ? "application/vnd.google-apps.shortcut" : folderMime,
    });
    assert.equal(url.searchParams.get("pageSize"), "50");
    assert.match(url.searchParams.get("q"), /in parents and trashed = false and mimeType !=/);
    return Response.json(url.searchParams.has("pageToken") ? { files: [] } : { files, nextPageToken: "page2" });
  };
  const metadata = () => createDriveMetadata({
    provider, serviceAccount: "drive-fixture@fixture.iam.gserviceaccount.com", oidcToken: "fixture-oidc",
    fetchRequest, blockedRoots: new Set([other]),
  });
  const initial = await metadata().list(root, []);
  assert.deepEqual(initial.items.map(item => item.name), ["資料", "Fixture.txt"]);
  assert.equal(initial.items[0].modifiedTime, "2026-12-05T02:00:00Z");
  assert.equal(initial.items[0].webViewLink, `https://drive.google.com/drive/folders/${child}`);
  assert.equal(initial.items[1].webViewLink, null);
  assert.equal(initial.nextToken, "page2");
  assert.deepEqual(await metadata().list(root, [child], initial.nextToken), { items: [], nextToken: null });
  assert(calls.some(url => url.searchParams.get("q")?.startsWith(`'${child}'`)));
  for (const id of [other, shortcut, "not-under-root"]) {
    await assert.rejects(metadata().list(root, [id]), error => error.code === "outside_root");
  }
  files = [{ id: "added-drive-file", name: "Added", mimeType: "text/plain" }, { ...files[0], name: "Renamed" }];
  assert.deepEqual((await metadata().list(root, [])).items.map(item => item.name), ["Added", "Renamed"]);
  outage = true;
  await assert.rejects(metadata().list(root, []), error => error.code === "unavailable");
  share = false;
  await assert.rejects(metadata().list(root, []), error => error instanceof DriveMetadataError && error.code === "not_accessible");
});
