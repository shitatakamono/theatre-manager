import { deepStrictEqual, strictEqual, throws } from "node:assert/strict";
import { it } from "node:test";
import { createOrganizationProjectHandlers } from "../lib/server/organization-project-handler.ts";
import { parseOrganizationMigrationManifest } from "../lib/server/organization-migration.ts";

it("derives identity from the token and does not forward privilege fields from the request", async () => {
  const calls = [];
  const handlers = createOrganizationProjectHandlers({
    verifyIdToken: async (token) => {
      if (token !== "fixture-token") throw new Error("bad token");
      return { uid: "verified-uid", name: "Fixture operator" };
    },
    list: async (uid) => { calls.push(uid); return [{ id: "fixture-a", name: "Fixture A" }]; },
    create: async (creator, data) => { calls.push({ creator, data }); return "new-project"; },
  });
  const url = "https://example.test/api/projects";
  strictEqual((await handlers.GET(new Request(url))).status, 401);
  strictEqual((await handlers.GET(new Request(url, { headers: { Authorization: "Bearer wrong" } }))).status, 401);
  const headers = { Authorization: "Bearer fixture-token" };
  deepStrictEqual(await (await handlers.GET(new Request(url, { headers }))).json(), {
    organizations: [{ id: "fixture-a", name: "Fixture A" }],
  });
  const response = await handlers.POST(new Request(url, { method: "POST", headers, body: JSON.stringify({
    title: "Fixture show", organizationId: "fixture-a", uid: "other", role: "admin", memberUids: ["other"],
  }) }));
  strictEqual(response.status, 201);
  deepStrictEqual(calls, ["verified-uid", {
    creator: { uid: "verified-uid", name: "Fixture operator" },
    data: { title: "Fixture show", organizationId: "fixture-a" },
  }]);
});

it("requires explicit, unique migration targets and administrators", () => {
  const manifest = { firebaseProjectId: "demo-fixture", organizationId: "fixture-a", name: " Fixture ",
    adminUids: ["uid-b", "uid-a"], projectIds: ["show-b", "show-a"] };
  deepStrictEqual(parseOrganizationMigrationManifest(manifest), {
    ...manifest, name: "Fixture", adminUids: ["uid-a", "uid-b"], projectIds: ["show-a", "show-b"],
  });
  throws(() => parseOrganizationMigrationManifest({ ...manifest, projectIds: ["a", "a"] }), /duplicate/);
  throws(() => parseOrganizationMigrationManifest({ ...manifest, projectIds: undefined }), /projectIds/);
  throws(() => parseOrganizationMigrationManifest({ ...manifest, adminUids: [] }), /administrator|at least one admin/);
  throws(() => parseOrganizationMigrationManifest({ ...manifest, organizationId: "wrong/path" }), /Invalid/);
});
