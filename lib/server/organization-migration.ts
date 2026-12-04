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

const receipts = "organizationMigrationReceipts";
const sha256 = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

type MigrationReceipt = {
  organizationId: string;
  createdOrganization: boolean;
  grantedUids: string[];
  assignedProjectIds: string[];
  postMigrationFingerprint: string;
  restoredAt?: FirebaseFirestore.Timestamp;
};

async function readOrganizationReferences(
  tx: FirebaseFirestore.Transaction,
  org: FirebaseFirestore.DocumentReference,
) {
  return Promise.all([
    tx.get(org.collection("organizationMembers").select()),
    tx.get(org.firestore.collection("projects").where("organizationId", "==", org.id).select()),
  ]);
}

function referenceVersions(
  docs: FirebaseFirestore.QueryDocumentSnapshot[],
  changedIds: string[],
  migrationTime?: FirebaseFirestore.Timestamp,
) {
  // The receipt and the migration writes share a commit. A later write changes the document version.
  const versions = new Map<string, ReturnType<typeof docVersion> | "migration">(
    docs.map((doc) => [doc.id, migrationTime && doc.updateTime.isEqual(migrationTime) ? "migration" : docVersion(doc)]),
  );
  for (const id of changedIds) versions.set(id, "migration");
  return [...versions.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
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
  const adminRefs = manifest.adminUids.map((uid) => orgRef.collection("organizationMembers").doc(uid));
  const projectRefs = manifest.projectIds.map((id) => db.collection("projects").doc(id));
  const apply = options.confirmHash !== undefined;

  return db.runTransaction(async (tx) => {
    const [org, ...docs] = await tx.getAll(orgRef, ...adminRefs, ...projectRefs);
    const admins = docs.slice(0, adminRefs.length);
    const projects = docs.slice(adminRefs.length);
    const orphanMembers = !org.exists && !(await tx.get(orgRef.collection("organizationMembers").limit(1))).empty;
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
    const hash = sha256({
      manifest, orgState, adminStates, projectStates, versions: [org, ...docs].map(docVersion),
    });
    const blocked = orgState === "conflict" || adminStates.includes("conflict")
      || projectStates.some(({ state }) => state === "conflict" || state === "missing");
    const grants = adminStates.filter((state) => state === "grant").length;
    const assignments = projectStates.filter(({ state }) => state === "assign").length;
    const writes = Number(orgState === "create") + grants + assignments;
    if (apply && blocked) throw new Error("Migration conflicts; no changes were committed");
    if (apply && writes && options.confirmHash !== hash) throw new Error("Migration plan changed; run dry-run again");
    const receiptId = apply && writes ? hash : null;
    if (receiptId) {
      const grantedUids = manifest.adminUids.filter((_, index) => adminStates[index] === "grant");
      const assignedProjectIds = projectStates.filter(({ state }) => state === "assign").map(({ projectId }) => projectId);
      const [members, linkedProjects] = await readOrganizationReferences(tx, orgRef);
      tx.create(db.collection(receipts).doc(receiptId), {
        organizationId: orgRef.id,
        createdOrganization: orgState === "create",
        grantedUids,
        assignedProjectIds,
        postMigrationFingerprint: sha256([
          orgState === "create" ? "migration" : docVersion(org),
          referenceVersions(members.docs, grantedUids),
          referenceVersions(linkedProjects.docs, assignedProjectIds),
        ]),
      } satisfies MigrationReceipt);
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
      appliedWrites: apply ? writes : 0, receiptId,
    };
  }, apply ? { maxAttempts: 5 } : { readOnly: true });
}

export async function restoreOrganizationMigration(
  app: App,
  receiptId: string,
  options: { confirmHash?: string } = {},
) {
  if (!/^[a-f0-9]{64}$/.test(receiptId)) throw new Error("Invalid migration receipt ID");
  const db = getFirestore(app);
  const receiptRef = db.collection(receipts).doc(receiptId);
  const apply = options.confirmHash !== undefined;

  return db.runTransaction(async (tx) => {
    const receipt = await tx.get(receiptRef);
    const recorded = receipt.data() as MigrationReceipt | undefined;
    const migrationTime = receipt.createTime;
    if (!recorded || !migrationTime) throw new Error("Migration receipt does not exist");
    if (recorded.restoredAt) throw new Error("Migration receipt was already restored");
    const { organizationId, createdOrganization, grantedUids, assignedProjectIds } = recorded;
    const orgRef = db.collection("organizations").doc(organizationId);
    const adminRefs = grantedUids.map((uid) => orgRef.collection("organizationMembers").doc(uid));
    const [org, [members, linkedProjects]] = await Promise.all([
      tx.get(orgRef),
      readOrganizationReferences(tx, orgRef),
    ]);
    const organizationVersion = org.updateTime?.isEqual(migrationTime) ? "migration" : docVersion(org);
    const fingerprint = sha256([
      organizationVersion,
      referenceVersions(members.docs, [], migrationTime),
      referenceVersions(linkedProjects.docs, [], migrationTime),
    ]);
    const memberIds = new Set(members.docs.map(({ id }) => id));
    // The SDK's collection metadata listing is outside the transaction. Operators must pause manual writes.
    const hasAdditionalReferences = (await orgRef.listCollections()).some(({ id }) => id !== "organizationMembers")
      || (await orgRef.collection("organizationMembers").listDocuments()).some(({ id }) => !memberIds.has(id))
      || (await Promise.all(adminRefs.map((ref) => ref.listCollections()))).some((collections) => collections.length > 0);
    const conflict = hasAdditionalReferences ? "unsupported_reference"
      : !org.exists || fingerprint !== recorded.postMigrationFingerprint ? "changed_since_migration" : null;
    const blocked = conflict !== null;
    const hash = sha256([receiptId, docVersion(receipt), fingerprint]);
    const writes = Number(createdOrganization) + grantedUids.length + assignedProjectIds.length;
    if (apply) {
      if (blocked) throw new Error("Migration restore conflicts; no changes were committed");
      if (hash !== options.confirmHash) throw new Error("Migration restore plan changed; run dry-run again");
      for (const id of assignedProjectIds) tx.update(db.collection("projects").doc(id), { organizationId: FieldValue.delete() });
      for (const ref of adminRefs) tx.delete(ref);
      if (createdOrganization) tx.delete(orgRef);
      tx.update(receiptRef, { restoredAt: FieldValue.serverTimestamp() });
    }
    return { receiptId, organizationId, createdOrganization, assignedProjectIds, revokedAdminCount: grantedUids.length,
      writes, appliedWrites: apply ? writes : 0, blocked, conflict, hash };
  }, apply ? { maxAttempts: 5 } : { readOnly: true });
}
