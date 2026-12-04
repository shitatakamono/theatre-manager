import { adminAuth, adminDb } from "@/lib/server/firebase-admin";
import { createOrganizationProjectHandlers } from "@/lib/server/organization-project-handler";
import { createOrganizationProject, listCreatableOrganizations } from "@/lib/server/organization-projects";

export const runtime = "nodejs";

const handlers = createOrganizationProjectHandlers({
  verifyIdToken: (token) => adminAuth.verifyIdToken(token, true),
  list: (uid) => listCreatableOrganizations(adminDb, uid),
  create: (creator, data) => createOrganizationProject(adminDb, creator, data),
});

export const GET = handlers.GET;
export const POST = handlers.POST;
