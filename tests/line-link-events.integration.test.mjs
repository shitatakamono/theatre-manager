import { deepStrictEqual, rejects, strictEqual } from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { deleteApp, getApps } from "firebase-admin/app";
import { getFirestore, Timestamp } from "firebase-admin/firestore";

const emulatorProjectId = "seisakuboard-conflict-test";
const projectId = "line-link-event-project";
const ownerUid = "line-event-owner";
const viewerUid = "line-event-viewer";
const lineUserId = `U${"a".repeat(32)}`;
const collections = ["projects", "userIntegrations", "lineUserLinks", "lineNotificationDeliveries", "insertionShippingAlertSettings"];
let db;
let service;
let accountLink;

function projectRef() { return db.collection("projects").doc(projectId); }

async function seed(role = "viewer") {
  await projectRef().set({ title: "連携通知テスト公演", memberUids: [ownerUid, viewerUid] });
  await Promise.all([
    projectRef().collection("members").doc(ownerUid).set({ uid: ownerUid, role: "owner" }),
    projectRef().collection("members").doc(viewerUid).set({ uid: viewerUid, role }),
    projectRef().collection("people").doc("person-a").set({ displayName: "参加者A", active: true, linkedUserUid: viewerUid }),
    projectRef().collection("participants").doc("person-a").set({ displayName: "参加者A", active: true, linkedUserUid: viewerUid }),
    projectRef().collection("participantLinkedUsers").doc(viewerUid).set({ participantId: "person-a" }),
    db.collection("userIntegrations").doc(viewerUid).collection("providers").doc("line").set({
      provider: "line", status: "linked", lineUserId, lineDisplayName: "LINE参加者",
    }),
    db.collection("lineUserLinks").doc(accountLink.getLineUserLinkId(lineUserId)).set({ uid: viewerUid, lineUserId }),
  ]);
}

before(async () => {
  process.env.GCLOUD_PROJECT = emulatorProjectId;
  process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID = emulatorProjectId;
  service = await import("../lib/server/line-link-events.ts");
  accountLink = await import("../lib/line-account-link.ts");
  db = getFirestore();
});
beforeEach(async () => {
  for (const collection of collections) {
    await db.recursiveDelete(db.collection(collection));
  }
  await seed();
});
after(async () => {
  for (const collection of collections) {
    await db.recursiveDelete(db.collection(collection));
  }
  await Promise.all(getApps().map((app) => deleteApp(app)));
});

describe("LINE project link repair and delivery", () => {
  it("classifies notification recipients by person ID and uses the existing people order", async () => {
    const { listNotificationRecipients } = await import("../lib/server/notification-recipients.ts");
    const { sortNotificationRecipients } = await import("../lib/notification-recipients.ts");
    const people = projectRef().collection("people");
    await Promise.all([
      projectRef().update({
        cast: [{ personId: "person-a", order: 1 }, { personId: "cast-b", order: 2 }],
        staff: [{ role: "制作", order: 1, members: [{ personId: "staff-a" }, { personId: "person-a" }] }],
      }),
      people.doc("person-a").update({ displayName: "おおた" }),
      people.doc("cast-b").set({ active: true, displayName: "あおき" }),
      people.doc("staff-a").set({ active: true, displayName: "いのうえ" }),
      people.doc("other").set({ active: true, displayName: "あおき" }),
      people.doc("duplicate").set({ active: true, displayName: "あい", linkedUserUid: viewerUid }),
      projectRef().collection("members").doc(ownerUid).update({ displayName: "うえだ" }),
    ]);
    const { rows } = await listNotificationRecipients({ uid: ownerUid, projectId, db });
    const shape = (sort) => sortNotificationRecipients(rows, sort).map(({ name, group }) => [name, group]);
    deepStrictEqual(shape("cast"), [
      ["あおき", "cast"], ["おおた", "cast"], ["いのうえ", "staff"], ["あおき", "other"], ["うえだ", "account"],
    ]);
    deepStrictEqual(shape("people"), [
      ["おおた", "cast"], ["あおき", "cast"], ["いのうえ", "staff"], ["あおき", "other"], ["うえだ", "account"],
    ]);
    strictEqual(rows.find(({ group }) => group === "account").peopleOrder, null);
    strictEqual(rows.find(({ name }) => name === "おおた").notifications.rehearsalReminder.status, "ready");
  });

  it("exposes the recipient matrix only to the project's owner without publishing ids or event history", async () => {
    const { listNotificationRecipients } = await import("../lib/server/notification-recipients.ts");
    const { createLineLinkEventHandlers } = await import("../lib/server/line-link-event-handler.ts");
    const handlers = createLineLinkEventHandlers({
      verifyIdToken: async (token) => ({ uid: token }),
      list: () => { throw new Error("history must not be loaded"); },
      listRecipients: (input) => listNotificationRecipients({ ...input, db }),
      repair: service.repairProjectPersonLineLink,
    });
    const get = (uid, id = projectId) => handlers.GET(new Request("https://app.test?view=notification-recipients", {
      headers: uid ? { Authorization: `Bearer ${uid}` } : {},
    }), { params: Promise.resolve({ projectId: id }) });
    await projectRef().collection("members").doc(ownerUid).update({ displayName: "公演管理者", email: "private@example.test" });
    await db.doc("projects/other/members/" + ownerUid).set({ role: "owner" });
    strictEqual((await get()).status, 401);
    strictEqual((await get(viewerUid)).status, 403);
    await projectRef().collection("members").doc(viewerUid).update({ role: "editor" });
    strictEqual((await get(viewerUid)).status, 403);
    strictEqual((await get(ownerUid, "other")).status, 403);
    const response = await get(ownerUid);
    strictEqual(response.status, 200);
    strictEqual(response.headers.get("cache-control"), "no-store");
    const raw = await response.text();
    for (const privateValue of [ownerUid, viewerUid, lineUserId, "private@example.test", "LINE参加者", "person-a", '"events"']) {
      strictEqual(raw.includes(privateValue), false);
    }
    deepStrictEqual(Object.keys(JSON.parse(raw)).sort(), ["rows", "shippingEnabled"]);
  });

  it("reflects current targeting, sender-specific link eligibility, failed settings, and removed people", async () => {
    const { listNotificationRecipients } = await import("../lib/server/notification-recipients.ts");
    const { countNotificationRecipients } = await import("../lib/notification-recipients.ts");
    const { loadLineReminderPeople, loadLineReminderRecipients } = await import("../lib/server/line-rehearsal-reminder.ts");
    const settings = db.doc("insertionShippingAlertSettings/" + projectId);
    const person = projectRef().collection("people").doc("person-a");
    const reverse = db.collection("lineUserLinks").doc(accountLink.getLineUserLinkId(lineUserId));
    const matrix = () => listNotificationRecipients({ uid: ownerUid, projectId, db });
    const participant = (result) => result.rows.find((row) => row.name === "参加者A");
    await projectRef().collection("people").doc("unlinked").set({ displayName: "未連携", active: true });
    await settings.set({ enabled: false, recipientUids: [viewerUid], changedAt: Timestamp.now() });
    let result = await matrix();
    strictEqual(result.shippingEnabled, false);
    deepStrictEqual(participant(result).notifications.shipping, { target: true, status: "paused" });
    strictEqual(result.rows.find((row) => row.name === "未連携").notifications.rehearsalReminder.status, "blocked");
    await settings.update({ enabled: true });
    result = await matrix();
    deepStrictEqual(participant(result).notifications, {
      rehearsalReminder: { target: true, status: "ready" }, rehearsalChange: { target: true, status: "ready" },
      shipping: { target: true, status: "ready" }, lineLink: { target: false, status: "excluded" },
    });
    const loaded = await loadLineReminderRecipients(db, projectId, await loadLineReminderPeople(db, projectId));
    strictEqual(countNotificationRecipients(result, "rehearsalReminder").ready, loaded.linked.length);
    await projectRef().collection("participantLinkedUsers").doc(viewerUid).delete();
    result = await matrix();
    strictEqual(participant(result).notifications.rehearsalChange.status, "blocked");
    strictEqual(participant(result).notifications.shipping.status, "ready");
    await reverse.delete();
    result = await matrix();
    strictEqual(participant(result).line, "linked");
    strictEqual(participant(result).notifications.shipping.status, "blocked");
    await settings.update({ recipientUids: ["bad/id"] });
    result = await matrix();
    strictEqual(result.shippingEnabled, null);
    deepStrictEqual(participant(result).notifications.shipping, { target: null, status: "unknown" });
    await settings.update({ recipientUids: [] });
    strictEqual(participant(await matrix()).notifications.shipping.status, "excluded");
    await person.update({ active: false });
    strictEqual(participant(await matrix()), undefined);
  });

  it("returns only the statuses of active linked people to the owner", async () => {
    await Promise.all([
      projectRef().collection("people").doc("person-no-line").set({ active: true, linkedUserUid: "no-line-uid" }),
      projectRef().collection("people").doc("person-inactive").set({ active: false, linkedUserUid: viewerUid }),
      projectRef().collection("people").doc("person-no-account").set({ active: true }),
      db.collection("userIntegrations").doc(viewerUid).collection("providers").doc("line")
        .update({ email: "private@example.test" }),
    ]);
    const { createLineLinkEventHandlers } = await import("../lib/server/line-link-event-handler.ts");
    const context = { params: Promise.resolve({ projectId }) };
    const handlers = createLineLinkEventHandlers({
      verifyIdToken: async (token) => ({ uid: token }),
      list: (input) => service.listLineLinkEvents({ ...input, db }),
      repair: service.repairProjectPersonLineLink,
    });
    const get = (uid) => handlers.GET(new Request("https://app.test", {
      headers: { Authorization: `Bearer ${uid}` },
    }), context);

    const response = await get(ownerUid);
    strictEqual(response.status, 200);
    deepStrictEqual(await response.json(), {
      events: [],
      lineStatuses: { "person-a": "linked", "person-no-line": "not_linked" },
    });
    strictEqual((await get(viewerUid)).status, 403);
    await projectRef().collection("members").doc(viewerUid).update({ role: "editor" });
    strictEqual((await get(viewerUid)).status, 403);
  });

  it("records the first settings link and later relinks without normal-login events", async () => {
    await service.recordRelinkEvents({ uid: viewerUid, lineDisplayName: "LINE参加者", sourceId: "state-a", db });
    await service.recordRelinkEvents({ uid: viewerUid, lineDisplayName: "LINE参加者", sourceId: "state-b", db });
    const events = await projectRef().collection("lineLinkEvents").get();
    strictEqual(events.size, 2);
    strictEqual((await projectRef().collection("lineLinkEvents")
      .doc(service.lineLinkEventId("state-a", projectId, "person-a")).get()).data().eventType, "linked");
    strictEqual((await projectRef().collection("lineLinkEvents")
      .doc(service.lineLinkEventId("state-b", projectId, "person-a")).get()).data().eventType, "relinked");
  });

  it("removes only the viewer's project link and membership while preserving global LINE linkage", async () => {
    await service.repairProjectPersonLineLink({ ownerUid, projectId, personId: "person-a", db });
    strictEqual((await projectRef().collection("people").doc("person-a").get()).data().linkedUserUid, null);
    strictEqual((await projectRef().collection("participants").doc("person-a").get()).data().linkedUserUid, null);
    strictEqual((await projectRef().collection("participantLinkedUsers").doc(viewerUid).get()).exists, false);
    strictEqual((await projectRef().collection("members").doc(viewerUid).get()).exists, false);
    strictEqual((await projectRef().get()).data().memberUids.includes(viewerUid), false);
    strictEqual((await db.collection("userIntegrations").doc(viewerUid).collection("providers").doc("line").get()).exists, true);
    strictEqual((await db.collection("lineUserLinks").doc(accountLink.getLineUserLinkId(lineUserId)).get()).exists, true);
    strictEqual((await projectRef().collection("lineLinkEvents").get()).size, 1);
  });

  it("rejects privileged and conflicting project links without partial deletion", async () => {
    await projectRef().collection("members").doc(viewerUid).update({ role: "editor" });
    await rejects(() => service.repairProjectPersonLineLink({ ownerUid, projectId, personId: "person-a", db }),
      (error) => error.code === "privileged_member");
    strictEqual((await projectRef().collection("people").doc("person-a").get()).data().linkedUserUid, viewerUid);
    await projectRef().collection("members").doc(viewerUid).update({ role: "viewer" });
    await projectRef().collection("people").doc("person-b").set({ displayName: "参加者B", active: true, linkedUserUid: viewerUid });
    await rejects(() => service.repairProjectPersonLineLink({ ownerUid, projectId, personId: "person-a", db }),
      (error) => error.code === "other_person_linked");
    strictEqual((await projectRef().collection("members").doc(viewerUid).get()).exists, true);
  });

  it("sends each owner once for the same event and stores no LINE user id in history", async () => {
    const ownerLineId = `U${"b".repeat(32)}`;
    await Promise.all([
      db.collection("userIntegrations").doc(ownerUid).collection("providers").doc("line").set({
        provider: "line", status: "linked", deliveryStatus: "reachable", lineUserId: ownerLineId,
      }),
      db.collection("lineUserLinks").doc(accountLink.getLineUserLinkId(ownerLineId)).set({ uid: ownerUid, lineUserId: ownerLineId }),
      projectRef().collection("lineLinkEvents").doc("event-a").set({
        eventType: "linked", personId: "person-a", personName: "参加者A", lineDisplayName: "LINE参加者",
        source: "invite_claim", occurredAt: Timestamp.now(),
      }),
    ]);
    const sent = [];
    const send = async (payload) => { sent.push(payload); };
    await service.dispatchLineLinkEvent({ projectId, eventId: "event-a", db, send });
    await service.dispatchLineLinkEvent({ projectId, eventId: "event-a", db, send });
    strictEqual(sent.length, 1);
    strictEqual(sent[0].text.includes("連携通知テスト公演"), true);
    strictEqual(sent[0].text.includes("参加者A"), true);
    strictEqual(sent[0].text.includes("LINE参加者"), true);
    const event = (await projectRef().collection("lineLinkEvents").doc("event-a").get()).data();
    strictEqual(event.lineUserId, undefined);
    strictEqual((await db.collection("lineNotificationDeliveries").get()).size, 1);
  });

  it("retries a due retryable owner notification without duplicating the event", async () => {
    const ownerLineId = `U${"c".repeat(32)}`;
    await Promise.all([
      db.collection("userIntegrations").doc(ownerUid).collection("providers").doc("line").set({
        provider: "line", status: "linked", deliveryStatus: "reachable", lineUserId: ownerLineId,
      }),
      db.collection("lineUserLinks").doc(accountLink.getLineUserLinkId(ownerLineId)).set({ uid: ownerUid, lineUserId: ownerLineId }),
      projectRef().collection("lineLinkEvents").doc("event-retry").set({
        eventType: "linked", personId: "person-a", personName: "参加者A", lineDisplayName: "LINE参加者",
        source: "invite_claim", occurredAt: Timestamp.now(),
      }),
    ]);
    await service.dispatchLineLinkEvent({
      projectId, eventId: "event-retry", db, send: async () => { throw new Error("temporary"); },
    });
    const delivery = (await db.collection("lineNotificationDeliveries").get()).docs[0];
    strictEqual(delivery.data().status, "failed_retryable");
    const now = Timestamp.now();
    await delivery.ref.update({ nextAttemptAt: Timestamp.fromMillis(now.toMillis() - 1) });
    const sent = [];
    const result = await service.retryDueLineLinkEvents({ now, db, send: async (payload) => { sent.push(payload); } });
    strictEqual(result.sentCount, 1);
    strictEqual(sent.length, 1);
    strictEqual((await delivery.ref.get()).data().status, "sent");
    strictEqual((await projectRef().collection("lineLinkEvents").get()).size, 1);
  });
});
