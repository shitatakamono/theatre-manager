import { FieldValue, type Firestore } from "firebase-admin/firestore";
import { isDocumentId, isOrganizationId, type CreatableOrganization } from "../organizations.ts";
import { getMemberDisplayName, normalizeInviteEmail } from "../member-invites.ts";

export class OrganizationProjectError extends Error {
  readonly status: 400 | 403;

  constructor(status: 400 | 403, message: string) {
    super(message);
    this.status = status;
  }
}

export type ProjectCreator = { uid: string; name?: string; email?: string; picture?: string };

function canCreateProject(data: FirebaseFirestore.DocumentData | undefined, uid: string): boolean {
  return data?.uid === uid && data.role === "admin";
}

export async function listCreatableOrganizations(db: Firestore, uid: string): Promise<CreatableOrganization[]> {
  if (!isDocumentId(uid)) throw new OrganizationProjectError(403, "作成権限がありません");
  const active = await db.collection("organizations").where("active", "==", true).select("name").get();
  const result: CreatableOrganization[] = [];
  for (let offset = 0; offset < active.size; offset += 100) {
    const organizations = active.docs.slice(offset, offset + 100);
    const refs = organizations.map((organization) => organization.ref.collection("organizationMembers").doc(uid));
    const memberships = await db.getAll(...refs, { fieldMask: ["uid", "role"] });
    const authorized = new Set(memberships.filter((membership) => canCreateProject(membership.data(), uid))
      .map((membership) => membership.ref.parent.parent!.id));
    for (const organization of organizations) {
      const name = organization.data().name;
      if (authorized.has(organization.id) && isOrganizationId(organization.id) && typeof name === "string" && name.trim()) {
        result.push({ id: organization.id, name });
      }
    }
  }
  return result.sort((a, b) => a.name.localeCompare(b.name, "ja") || a.id.localeCompare(b.id));
}

export async function createOrganizationProject(
  db: Firestore,
  creator: ProjectCreator,
  data: { title?: unknown; organizationId?: unknown }
): Promise<string> {
  const { organizationId } = data;
  if (!isOrganizationId(organizationId)) throw new OrganizationProjectError(400, "団体を選択してください");
  if (!isDocumentId(creator.uid)) throw new OrganizationProjectError(403, "作成権限がありません");
  const title = typeof data.title === "string" ? data.title.trim() : "";
  if (!title || title.length > 120) throw new OrganizationProjectError(400, "公演名は1〜120文字で入力してください");
  const organization = db.collection("organizations").doc(organizationId);
  const project = db.collection("projects").doc();
  await db.runTransaction(async (tx) => {
    const [org, member] = await tx.getAll(organization, organization.collection("organizationMembers").doc(creator.uid));
    if (org.data()?.active !== true || !canCreateProject(member.data(), creator.uid)) {
      throw new OrganizationProjectError(403, "この団体で公演を作成する権限がありません");
    }
    const now = FieldValue.serverTimestamp();
    tx.create(project, { title, organizationId, memberUids: [creator.uid], createdAt: now });
    tx.create(project.collection("members").doc(creator.uid), {
      uid: creator.uid, role: "owner", displayName: getMemberDisplayName({ displayName: creator.name }),
      email: normalizeInviteEmail(creator.email ?? ""),
      ...(creator.picture ? { photoURL: creator.picture } : {}),
      createdAt: now, updatedAt: now, joinedAt: now, profileUpdatedAt: now,
    });
  });
  return project.id;
}
