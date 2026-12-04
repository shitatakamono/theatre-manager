import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { applicationDefault, deleteApp, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";
import { getFirestore } from "firebase-admin/firestore";
import { migrateOrganization, parseOrganizationMigrationManifest, restoreOrganizationMigration } from "../lib/server/organization-migration.ts";

async function main() {
  const { values } = parseArgs({ options: {
    project: { type: "string" }, manifest: { type: "string" }, restore: { type: "string" }, apply: { type: "string" },
    "allow-live": { type: "boolean" },
  } });
  if (!values.project || Boolean(values.manifest) === Boolean(values.restore)
    || (values.apply !== undefined && !/^[a-f0-9]{64}$/.test(values.apply))) {
    throw new Error("Specify --project ID and either --manifest FILE or --restore RECEIPT_ID; optionally --apply REVIEWED_SHA256");
  }
  const manifest = values.manifest ? parseOrganizationMigrationManifest(JSON.parse(await readFile(values.manifest, "utf8"))) : null;
  if (manifest && values.project !== manifest.firebaseProjectId) throw new Error("Project does not match the manifest");
  const local = (host) => /^(?:127\.0\.0\.1|localhost):[1-9][0-9]{0,4}$/.test(host ?? "");
  const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
  const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
  const emulator = Boolean(firestoreHost || authHost);
  if (emulator ? (!local(firestoreHost) || !local(authHost) || !values.project.startsWith("demo-"))
    : (!values["allow-live"] || values.project.startsWith("demo-"))) {
    throw new Error("Use both loopback emulators with a demo project, or explicitly authorize a real project with --allow-live");
  }
  if (process.env.GOOGLE_APPLICATION_CREDENTIALS || process.env.FIREBASE_ADMIN_PRIVATE_KEY) {
    throw new Error("Use authorized user ADC for live access; key-file credentials are not accepted");
  }
  const app = initializeApp({ projectId: values.project, ...(emulator ? {} : { credential: applicationDefault() }) });
  try {
    if (!manifest) {
      const result = await restoreOrganizationMigration(app, values.restore, { confirmHash: values.apply });
      console.log(JSON.stringify({ mode: values.apply ? "restore-apply" : "restore-dry-run", ...result }, null, 2));
      if (result.blocked) process.exitCode = 2;
      return;
    }
    const db = getFirestore(app);
    const accounts = await getAuth(app).getUsers(manifest.adminUids.map((uid) => ({ uid })));
    if (accounts.notFound.length || accounts.users.some((user) => user.disabled)) {
      throw new Error("One or more specified administrators are missing or disabled");
    }
    const total = (await db.collection("projects").count().get()).data().count;
    const result = await migrateOrganization(app, manifest, { confirmHash: values.apply });
    const counts = { totalProjects: total, specifiedProjects: manifest.projectIds.length,
      outsideScope: total - result.projects.filter(({ state }) => state !== "missing").length };
    console.log(JSON.stringify({ mode: values.apply ? "apply" : "dry-run", ...counts, ...result }, null, 2));
    if (values.apply) {
      const after = await migrateOrganization(app, manifest);
      console.log(JSON.stringify({ mode: "verification", assigned: after.alreadyAssigned, admins: after.existingAdmins, pendingWrites: after.writes }));
      if (after.blocked || after.writes !== 0) throw new Error("Post-commit verification failed; use dry-run to inspect before retrying");
    } else if (result.blocked) {
      process.exitCode = 2;
    }
  } finally {
    await deleteApp(app);
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : "";
  const safe = /^(Invalid (migration|or duplicate)|Specify |Project does not|Use both |Use authorized |One or more |Migration (conflicts|plan changed|restore |receipt )|Post-commit)/;
  console.error(safe.test(message) ? message : "Migration could not be verified. Run a fresh dry-run before retrying.");
  process.exitCode = 1;
});
