import { createHash } from "node:crypto";
import type { App } from "firebase-admin/app";
import { FieldValue, getFirestore } from "firebase-admin/firestore";
import { isDocumentId, isOrganizationId } from "../organizations.ts";

export const MAX_ORGANIZATION_MIGRATION_ITEMS = 100;

export type OrganizationMigrationManifest = {
  firebaseProjectId: string;
  organizationId: string;
  name: string;
  adminUids: string[];
  projectIds: string[];
};

function ids(value: unknown, label: string): string[] {
  if (!Array.isArray(value) || value.length > MAX_ORGANIZATION_MIGRATION_ITEMS || !value.every(isDocumentId)
    || new Set(value).size !== value.length) throw new Error(`Invalid or duplicate ${label}`);
  return [...value].sort();
}

export function parseOrganizationMigrationManifest(value: unknown): OrganizationMigrationManifest {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid migration manifest");
  const body = value as Record<string, unknown>;
  if (Object.keys(body).some((key) => !["firebaseProjectId", "organizationId", "name", "adminUids", "projectIds"].includes(key))
    || typeof body.firebaseProjectId !== "string" || !/^[a-z][a-z0-9-]{4,62}$/.test(body.firebaseProjectId)
    || !isOrganizationId(body.organizationId)
    || typeof body.name !== "string" || !body.name.trim() || body.name.trim().length > 120) {
    throw new Error("Invalid migration manifest fields");
  }
  const adminUids = ids(body.adminUids, "adminUids");
  const projectIds = ids(body.projectIds, "projectIds");
  if (adminUids.length + projectIds.length > MAX_ORGANIZATION_MIGRATION_ITEMS || !adminUids.length) {
    throw new Error("Specify at least one admin and at most 100 total records per manifest");
  }
  return { firebaseProjectId: body.firebaseProjectId, organizationId: body.organizationId,
    name: body.name.trim(), adminUids, projectIds };
}

type ProjectState = "assign" | "already_assigned" | "missing" | "conflict";
type AdminState = "grant" | "already_admin" | "conflict";

function docVersion(doc: FirebaseFirestore.DocumentSnapshot) {
  return doc.updateTime ? [doc.updateTime.seconds, doc.updateTime.nanoseconds] : null;
}

export async function migrateOrganization(
  app: App,
  rawManifest: OrganizationMigrationManifest,
  options: { confirmHash?: string } = {},
) {
  const manifest = parseOrganizationMigrationManifest(rawManifest);
  if (app.options.projectId !== manifest.firebaseProjectId) throw new Error("Manifest project does not match Firestore");
  const db = getFirestore(app);
  const orgRef = db.collection("organizations").doc(manifest.organizationId);
  const adminRefs = manifest.adminUids.map((uid) => orgRef.collection("members").doc(uid));
  const projectRefs = manifest.projectIds.map((id) => db.collection("projects").doc(id));
  const apply = options.confirmHash !== undefined;

  return db.runTransaction(async (tx) => {
    const [org, ...docs] = await tx.getAll(orgRef, ...adminRefs, ...projectRefs);
    const admins = docs.slice(0, adminRefs.length);
    const projects = docs.slice(adminRefs.length);
    const orphanMembers = !org.exists && !(await tx.get(orgRef.collection("members").limit(1))).empty;
    const orgState = orphanMembers || (org.exists && (org.data()?.name !== manifest.name || org.data()?.active !== true))
      ? "conflict" : org.exists ? "existing" : "create";
    const adminStates: AdminState[] = admins.map((member) => !member.exists ? "grant"
      : member.data()?.role === "admin" && member.data()?.uid === member.id ? "already_admin" : "conflict");
    const projectStates = projects.map((project): { projectId: string; state: ProjectState } => {
      const data = project.data();
      return { projectId: project.id, state: !data ? "missing"
        : !Object.hasOwn(data, "organizationId") ? "assign"
          : data.organizationId === manifest.organizationId ? "already_assigned" : "conflict" };
    });
    const hash = createHash("sha256").update(JSON.stringify({
      manifest, orgState, adminStates, projectStates, versions: [org, ...docs].map(docVersion),
    })).digest("hex");
    const blocked = orgState === "conflict" || adminStates.includes("conflict")
      || projectStates.some(({ state }) => state === "conflict" || state === "missing");
    const grants = adminStates.filter((state) => state === "grant").length;
    const assignments = projectStates.filter(({ state }) => state === "assign").length;
    const writes = Number(orgState === "create") + grants + assignments;
    if (apply && blocked) throw new Error("Migration conflicts; no changes were committed");
    if (apply && writes && options.confirmHash !== hash) throw new Error("Migration plan changed; run dry-run again");
    if (apply && writes) {
      if (orgState === "create") tx.create(orgRef, { name: manifest.name, active: true, createdAt: FieldValue.serverTimestamp() });
      adminStates.forEach((state, index) => {
        if (state === "grant") tx.create(adminRefs[index], { uid: manifest.adminUids[index], role: "admin", createdAt: FieldValue.serverTimestamp() });
      });
      projectStates.forEach(({ state }, index) => {
        if (state === "assign") tx.update(projectRefs[index], { organizationId: manifest.organizationId });
      });
    }
    return {
      organizationState: orgState, projects: projectStates, blocked, hash, assignments, grants, writes,
      alreadyAssigned: projectStates.filter(({ state }) => state === "already_assigned").length,
      existingAdmins: adminStates.filter((state) => state === "already_admin").length,
      adminConflicts: adminStates.filter((state) => state === "conflict").length,
      appliedWrites: apply ? writes : 0,
    };
  }, apply ? { maxAttempts: 5 } : { readOnly: true });
}
