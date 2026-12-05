import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { deleteApp, initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { createDriveFolderHandler } from "../lib/server/drive-folder-handler.ts";
import { createDriveFolderStore } from "../lib/server/drive-folder-store.ts";
import { DriveMetadataError } from "../lib/server/drive-metadata.ts";

const projectId = "drive-assets-fixture";
const root = "fixture-shared-root";
const root2 = "fixture-other-root";
let app;
let project;

before(async () => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? "", /^(127\.0\.0\.1|localhost):\d+$/);
  app = initializeApp({ projectId: "seisakuboard-conflict-test" }, "drive-assets-fixture");
  project = getFirestore(app).doc(`projects/${projectId}`);
  await project.set({ memberUids: ["owner1", "editor1", "viewer1"] });
  await Promise.all(["owner", "editor", "viewer", "outsider"].map(role =>
    project.collection("members").doc(role + "1").set({ uid: role + "1", role })));
});

after(async () => {
  if (app) {
    try { await getFirestore(app).recursiveDelete(project); }
    finally { await deleteApp(app); }
  }
});

test("Owner registers, edits and removes folders atomically; private metadata is filtered by project and role", async () => {
  let shared = true;
  const handler = createDriveFolderHandler({
    verify: async token => token,
    approved: id => new Set(id === projectId ? [root, root2] : []),
    store: createDriveFolderStore(getFirestore(app)),
    cursorSecret: "integration fixture secret used for pagination",
    drive: () => ({
      verifyFolder: async () => {
        if (!shared) throw new DriveMetadataError("not_accessible");
      },
      list: async () => {
        if (!shared) throw new DriveMetadataError("not_accessible");
        return { items: [{ name: "Test.txt" }], nextToken: null };
      },
    }),
  });
  const call = (role, body, id = projectId) => handler(new Request("https://test.invalid", {
    method: "POST", headers: { Authorization: "Bearer " + role + "1" }, body: JSON.stringify(body),
  }), id);
  const save = { action: "save", name: "資料 A", url: `https://drive.google.com/drive/folders/${root}` };
  for (const role of ["viewer", "editor", "outsider"]) assert.equal((await call(role, save)).status, 403);
  shared = false;
  assert.equal((await call("owner", save)).status, 404);
  shared = true;
  const attempts = await Promise.all([call("owner", save), call("owner", save)]);
  assert.deepEqual(attempts.map(r => r.status).sort(), [200, 409]);
  assert.equal((await call("owner", { ...save, name: "資料 B", url: `https://drive.google.com/drive/folders/${root2}`, audience: "members" })).status, 200);
  const { folders } = await (await call("editor", { action: "folders" })).json();
  assert.deepEqual(folders.map(f => f.id), [root, root2]);
  assert.equal(folders[0].audience, "editors");
  assert.deepEqual((await (await call("viewer", { action: "folders" })).json()).folders.map(f => f.id), [root2]);
  assert.equal((await call("viewer", { action: "items", id: root })).status, 403);
  assert.equal((await call("viewer", { action: "items", id: root2 })).status, 200);
  assert.equal((await call("owner", { action: "items", id: root }, "different-project")).status, 403);
  shared = false;
  assert.equal((await call("viewer", { action: "items", id: root2 })).status, 404);
  shared = true;
  const edit = { ...save, name: "資料更新", previousId: root, previousRevision: folders[0].revision };
  assert.equal((await call("owner", edit)).status, 200);
  assert.equal((await call("owner", edit)).status, 409);
  const { folders: updated } = await (await call("owner", { action: "folders" })).json();
  const folder = updated.find(entry => entry.id === root);
  assert.equal(folder.name, edit.name);
  assert.equal((await call("owner", { action: "remove", id: root, revision: folder.revision })).status, 200);
  assert.equal((await call("owner", { action: "items", id: root })).status, 403);
});
