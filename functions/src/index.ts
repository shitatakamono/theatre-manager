import { getApps, initializeApp } from "firebase-admin/app";
import { Timestamp } from "firebase-admin/firestore";
import { logger } from "firebase-functions";
import { defineSecret, defineString } from "firebase-functions/params";
import { setGlobalOptions } from "firebase-functions/v2";
import {
  onDocumentCreated,
  onDocumentDeleted,
  onDocumentUpdated,
  onDocumentWritten,
} from "firebase-functions/v2/firestore";
import { onSchedule } from "firebase-functions/v2/scheduler";

import {
  didProjectCastStaffEligibilityChange,
  enqueueGoogleCalendarSyncForUids,
  planGoogleCalendarLinkedUserTrigger,
  planGoogleCalendarPersonTriggers,
  planGoogleCalendarRehearsalTrigger,
  type GoogleCalendarTriggerAudience,
} from "../../lib/google-calendar-sync-triggers";
import {
  runGoogleCalendarPendingJobIfNeeded,
  runGoogleCalendarRetryJobsSequentially,
  type GoogleCalendarRuntimeJob,
} from "../../lib/google-calendar-sync-runtime";
import { adminDb } from "../../lib/server/firebase-admin";
import {
  getGoogleCalendarMappingOwnersForProject,
  getGoogleCalendarSyncUsersForProject,
} from "../../lib/server/google-calendar-sync-audience";
import {
  enqueueGoogleCalendarProjectSync,
} from "../../lib/server/google-calendar-sync-jobs";
import {
  runGoogleCalendarProjectSyncJob,
} from "../../lib/server/google-calendar-sync-worker";
import {
  retryDueLineRehearsalReminders,
  runTomorrowLineRehearsalReminders,
} from "../../lib/server/line-rehearsal-reminder";
import { dispatchLineLinkEvent, retryDueLineLinkEvents } from "../../lib/server/line-link-events";
import { runInsertionShippingAlerts } from "../../lib/server/insertion-shipping-alert";
import { sendLinePushTextMessage } from "../../lib/server/line-messaging";
import {
  recordRehearsalChangeNotificationEvent,
  retryRehearsalChangeNotifications,
  runRehearsalChangeNotifications,
} from "../../lib/server/line-rehearsal-change";

import { prepareProjectLineChanges, sendDueProjectLineChanges } from "../../lib/server/project-line-change-delivery";
import { projectLineActivation, recordProjectLineChange, type ChangeKind } from "../../lib/server/project-line-change-events";

if (getApps().length === 0) initializeApp();

// Firestore is in nam5. us-central1 is the closest supported Functions region.
setGlobalOptions({ region: "us-central1" });

const PROJECT_DOCUMENT = "projects/{projectId}";
const REHEARSAL_DOCUMENT = `${PROJECT_DOCUMENT}/rehearsals/{rehearsalId}`;
const PERSON_DOCUMENT = `${PROJECT_DOCUMENT}/people/{personId}`;
const LINKED_USER_DOCUMENT = `${PROJECT_DOCUMENT}/participantLinkedUsers/{uid}`;
const LINE_LINK_EVENT_DOCUMENT = `${PROJECT_DOCUMENT}/lineLinkEvents/{eventId}`;
const SYNC_JOB_DOCUMENT = "googleCalendarSyncJobs/{jobId}";
const RETRY_JOB_LIMIT = 10;
const googleCalendarWorkerSecrets = [
  defineSecret("GOOGLE_CALENDAR_CLIENT_ID"),
  defineSecret("GOOGLE_CALENDAR_CLIENT_SECRET"),
  defineSecret("GOOGLE_CALENDAR_TOKEN_ENCRYPTION_KEY"),
];
const lineChannelAccessToken = defineSecret("LINE_CHANNEL_ACCESS_TOKEN");
const projectLineActiveFrom = defineString("PROJECT_LINE_CHANGES_ACTIVE_FROM", { default: "" });

function timestampMillis(value: unknown): number | null {
  return value instanceof Timestamp ? value.toMillis() : null;
}

function runtimeJob(data: FirebaseFirestore.DocumentData | undefined):
GoogleCalendarRuntimeJob | null {
  if (!data
    || typeof data.uid !== "string"
    || typeof data.projectId !== "string"
    || typeof data.status !== "string"
    || !Number.isInteger(data.generation)) {
    return null;
  }
  return {
    uid: data.uid,
    projectId: data.projectId,
    status: data.status,
    generation: data.generation,
    nextAttemptAtMillis: timestampMillis(data.nextAttemptAt),
  };
}

async function audienceUids(
  projectId: string,
  audience: GoogleCalendarTriggerAudience
): Promise<string[]> {
  if (audience === "mapping_owners") {
    return getGoogleCalendarMappingOwnersForProject(projectId);
  }
  return (await getGoogleCalendarSyncUsersForProject(projectId)).normalSyncUids;
}

async function enqueueForAudience(input: {
  projectId: string;
  audience: GoogleCalendarTriggerAudience;
  reason: string;
}): Promise<void> {
  const result = await enqueueGoogleCalendarSyncForUids({
    projectId: input.projectId,
    uids: await audienceUids(input.projectId, input.audience),
    reason: input.reason,
    enqueue: enqueueGoogleCalendarProjectSync,
  });
  if (result.failedCount > 0) {
    logger.error("google_calendar_sync_job_enqueue_failed", {
      requestedCount: result.requestedCount,
      enqueuedCount: result.enqueuedCount,
      failedCount: result.failedCount,
      errorCodes: result.errorCodes,
    });
    // Retrying the event is safe: deterministic jobs coalesce duplicate reasons.
    throw new Error("google_calendar_sync_job_enqueue_failed");
  }
}

async function enqueueNormalUidRequests(
  projectId: string,
  requests: Array<{ uid: string; reason: string }>
): Promise<void> {
  if (requests.length === 0) return;
  const normalUids = new Set(
    (await getGoogleCalendarSyncUsersForProject(projectId)).normalSyncUids
  );
  for (const reason of [...new Set(requests.map((request) => request.reason))].sort()) {
    await enqueueGoogleCalendarSyncForUids({
      projectId,
      uids: requests
        .filter((request) => request.reason === reason && normalUids.has(request.uid))
        .map((request) => request.uid),
      reason,
      enqueue: enqueueGoogleCalendarProjectSync,
    }).then((result) => {
      if (result.failedCount > 0) {
        logger.error("google_calendar_sync_job_enqueue_failed", {
          requestedCount: result.requestedCount,
          enqueuedCount: result.enqueuedCount,
          failedCount: result.failedCount,
          errorCodes: result.errorCodes,
        });
        throw new Error("google_calendar_sync_job_enqueue_failed");
      }
    });
  }
}

export const onRehearsalCreated = onDocumentCreated(
  { document: REHEARSAL_DOCUMENT, retry: true },
  async (event) => {
    const plan = planGoogleCalendarRehearsalTrigger("create");
    await Promise.all([
      recordRehearsalChangeNotificationEvent({
        eventId: event.id,
        projectId: event.params.projectId,
        rehearsalId: event.params.rehearsalId,
        eventType: "created",
        after: event.data?.data(),
      }),
      plan ? enqueueForAudience({ projectId: event.params.projectId, ...plan }) : Promise.resolve(),
    ]);
  }
);

export const onRehearsalUpdated = onDocumentUpdated(
  { document: REHEARSAL_DOCUMENT, retry: true },
  async (event) => {
    const plan = planGoogleCalendarRehearsalTrigger(
      "update",
      event.data?.before.data(),
      event.data?.after.data()
    );
    await Promise.all([
      recordRehearsalChangeNotificationEvent({
        eventId: event.id,
        projectId: event.params.projectId,
        rehearsalId: event.params.rehearsalId,
        eventType: "updated",
        before: event.data?.before.data(),
        after: event.data?.after.data(),
      }),
      plan ? enqueueForAudience({ projectId: event.params.projectId, ...plan }) : Promise.resolve(),
    ]);
  }
);

export const onRehearsalDeleted = onDocumentDeleted(
  { document: REHEARSAL_DOCUMENT, retry: true },
  async (event) => {
    const plan = planGoogleCalendarRehearsalTrigger("delete");
    await Promise.all([
      recordRehearsalChangeNotificationEvent({
        eventId: event.id,
        projectId: event.params.projectId,
        rehearsalId: event.params.rehearsalId,
        eventType: "deleted",
        before: event.data?.data(),
      }),
      plan ? enqueueForAudience({ projectId: event.params.projectId, ...plan }) : Promise.resolve(),
    ]);
  }
);

export const onPersonWritten = onDocumentWritten(
  { document: PERSON_DOCUMENT, retry: true },
  async (event) => {
    const requests = planGoogleCalendarPersonTriggers(
      event.data?.before.data(),
      event.data?.after.data()
    );
    await enqueueNormalUidRequests(event.params.projectId, requests);
  }
);

export const onParticipantLinkedUserWritten = onDocumentWritten(
  { document: LINKED_USER_DOCUMENT, retry: true },
  async (event) => {
    const requests = planGoogleCalendarLinkedUserTrigger({
      uid: event.params.uid,
      beforeParticipantId: event.data?.before.data()?.participantId,
      afterParticipantId: event.data?.after.data()?.participantId,
    });
    await enqueueNormalUidRequests(event.params.projectId, requests);
  }
);

export const onProjectUpdated = onDocumentUpdated(
  { document: PROJECT_DOCUMENT, retry: true },
  async (event) => {
    if (!didProjectCastStaffEligibilityChange(
      event.data?.before.data(),
      event.data?.after.data()
    )) return;
    await enqueueForAudience({
      projectId: event.params.projectId,
      audience: "normal",
      reason: "cast_staff_changed",
    });
  }
);

export const onGoogleCalendarSyncJobPending = onDocumentWritten(
  {
    document: SYNC_JOB_DOCUMENT,
    retry: true,
    timeoutSeconds: 240,
    memory: "256MiB",
    secrets: googleCalendarWorkerSecrets,
  },
  async (event) => {
    const before = runtimeJob(event.data?.before.data());
    const after = runtimeJob(event.data?.after.data());
    await runGoogleCalendarPendingJobIfNeeded({
      before,
      after,
      // The worker owns claim/complete/fail. A duplicate delivery that cannot
      // claim the job is a normal successful invocation.
      runWorker: runGoogleCalendarProjectSyncJob,
    });
  }
);

export const retryGoogleCalendarSyncJobs = onSchedule(
  {
    schedule: "every 1 minutes",
    timeoutSeconds: 240,
    memory: "256MiB",
    secrets: googleCalendarWorkerSecrets,
  },
  async () => {
    const now = Timestamp.now();
    const snapshot = await adminDb
      .collection("googleCalendarSyncJobs")
      .where("status", "==", "retry")
      .where("nextAttemptAt", "<=", now)
      .orderBy("nextAttemptAt", "asc")
      .limit(RETRY_JOB_LIMIT)
      .get();
    const jobs = snapshot.docs
      .map((document) => runtimeJob(document.data()))
      .filter((job): job is GoogleCalendarRuntimeJob => job !== null);
    const result = await runGoogleCalendarRetryJobsSequentially({
      jobs,
      nowMillis: now.toMillis(),
      limit: RETRY_JOB_LIMIT,
      runWorker: runGoogleCalendarProjectSyncJob,
    });
    if (result.failedCount > 0) {
      logger.error("google_calendar_retry_worker_invocation_failed", {
        selectedCount: result.selectedCount,
        processedCount: result.processedCount,
        failedCount: result.failedCount,
        errorCodes: result.errorCodes,
      });
    }
  }
);

export const sendTomorrowRehearsalLineReminders = onSchedule(
  {
    schedule: "0 12 * * *",
    timeZone: "Asia/Tokyo",
    timeoutSeconds: 540,
    memory: "256MiB",
    secrets: [lineChannelAccessToken],
  },
  async () => {
    const result = await runTomorrowLineRehearsalReminders();
    logger.info("line_rehearsal_reminder_completed", {
      projectCount: result.targetProjectCount,
      rehearsalCount: result.rehearsalCount,
      participantCount: result.participantCount,
      linkedCount: result.linkedCount,
      unlinkedCount: result.unlinkedCount,
      recipientCount: result.recipientCount,
      sentCount: result.sentCount,
      skippedCount: result.skippedCount,
      failedCount: result.failedCount,
    });
  }
);

export const retryRehearsalLineReminders = onSchedule(
  {
    schedule: "every 10 minutes",
    timeZone: "Asia/Tokyo",
    timeoutSeconds: 540,
    memory: "256MiB",
    secrets: [lineChannelAccessToken],
  },
  async () => {
    const [results, linkResult] = await Promise.all([
      retryDueLineRehearsalReminders(),
      retryDueLineLinkEvents(),
      runInsertionShippingAlerts({
        db: adminDb,
        now: new Date(),
        planningActiveFrom: process.env.INSERTION_PLANS_ACTIVE_FROM,
        appUrl: "https://seisakuboard.geki-curry.com",
        send: (payload) => sendLinePushTextMessage({ ...payload, accessToken: lineChannelAccessToken.value() }),
      }).then((summary) => {
        if (!summary) return;
        if (summary.processingErrorCount || summary.failedCount) logger.warn("insertion_shipping_alert_run_completed", summary);
        else logger.info("insertion_shipping_alert_run_completed", summary);
      }).catch(() => logger.error("insertion_shipping_alert_run_failed", { code: "shipping_run_failed" })),
      runInsertionPlanSchedule(),
    ]);
    logger.info("line_rehearsal_reminder_retry_completed", {
      batchCount: results.length,
      sentCount: results.reduce((sum, result) => sum + result.sentCount, 0),
      skippedCount: results.reduce((sum, result) => sum + result.skippedCount, 0),
      failedCount: results.reduce((sum, result) => sum + result.failedCount, 0),
    });
    logger.info("line_link_notification_retry_completed", linkResult);
  }
);

export const onLineLinkEventCreated = onDocumentCreated(
  {
    document: LINE_LINK_EVENT_DOCUMENT,
    timeoutSeconds: 120,
    memory: "256MiB",
    secrets: [lineChannelAccessToken],
  },
  async (event) => {
    await dispatchLineLinkEvent({
      projectId: event.params.projectId,
      eventId: event.params.eventId,
    });
  }
);

async function runRehearsalChangeSchedule(slot: "12" | "20"): Promise<void> {
  const result = await runRehearsalChangeNotifications({ slot });
  logger.info("line_rehearsal_change_notification_completed", {
    eventCount: result.eventCount,
    projectCount: result.projectCount,
    batchCount: result.batchCount,
    rehearsalCount: result.rehearsalCount,
    noopCount: result.noopCount,
    recipientCount: result.recipientCount,
    sentCount: result.sentCount,
    skippedCount: result.skippedCount,
    failedCount: result.failedCount,
    retryCount: result.retryCount,
    suppressedCount: result.suppressedCount,
  });
}

export const sendNoonRehearsalChangeLineNotifications = onSchedule(
  {
    schedule: "0 12 * * *",
    timeZone: "Asia/Tokyo",
    timeoutSeconds: 540,
    memory: "256MiB",
    secrets: [lineChannelAccessToken],
  },
  async () => runRehearsalChangeSchedule("12")
);

async function runInsertionPlanSchedule(): Promise<void> {
  try {
    const summary = await runInsertionShippingAlerts({
      db: adminDb,
      now: new Date(),
      slot: "plans",
      planningActiveFrom: process.env.INSERTION_PLANS_ACTIVE_FROM,
      appUrl: "https://seisakuboard.geki-curry.com",
      send: (payload) => sendLinePushTextMessage({ ...payload, accessToken: lineChannelAccessToken.value() }),
    });
    if (summary) logger.info("insertion_plans_completed", summary);
  } catch {
    logger.error("insertion_plans_run_failed");
  }
}

export const sendEveningRehearsalChangeLineNotifications = onSchedule(
  {
    schedule: "0 20 * * *",
    timeZone: "Asia/Tokyo",
    timeoutSeconds: 540,
    memory: "256MiB",
    secrets: [lineChannelAccessToken],
  },
  async () => { await Promise.all([runRehearsalChangeSchedule("20"), runInsertionPlanSchedule()]); }
);

export const retryRehearsalChangeLineNotifications = onSchedule(
  {
    schedule: "every 10 minutes",
    timeZone: "Asia/Tokyo",
    timeoutSeconds: 540,
    memory: "256MiB",
    secrets: [lineChannelAccessToken],
  },
  async () => {
    const result = await retryRehearsalChangeNotifications();
    logger.info("line_rehearsal_change_notification_retry_completed", {
      sentCount: result.sentCount,
      failedCount: result.failedCount,
      retryCount: result.retryCount,
    });
  }
);

function watchProjectLineChanges(collection: string, kind: ChangeKind) {
  return onDocumentWritten({ document: `${PROJECT_DOCUMENT}/${collection}/{targetId}`, retry: true }, async (event) => {
    if (!event.data) return;
    const activation = projectLineActivation(projectLineActiveFrom.value());
    if (activation === null) return;
    const eventTime = Date.parse(event.time);
    const fraction = event.time.match(/\.(\d+)(?:Z|[+-])/i)?.[1] ?? "";
    const occurredAt = event.data.after.updateTime ?? new Timestamp(
      Math.floor(eventTime / 1000), Math.floor(Number(fraction.padEnd(9, "0").slice(0, 9)) / 1000) * 1000,
    );
    await recordProjectLineChange({
      db: adminDb, activation, kind, occurredAt, eventId: event.id,
      projectId: event.params.projectId, targetId: event.params.targetId,
      before: event.data.before.data(), after: event.data.after.data(),
    });
  });
}

export const onInsertionInformationChanged = watchProjectLineChanges("externalPerformances", "insertion");
export const onAttendanceRecordChanged = watchProjectLineChanges("attendanceRecords", "attendance");

async function runProjectLineSchedule(scheduleTime: string) {
  const activation = projectLineActivation(projectLineActiveFrom.value());
  if (activation === null) return;
  const scheduledAt = Date.parse(scheduleTime);
  if (!Number.isFinite(scheduledAt)) throw new Error("invalid_project_line_schedule_time");
  const preparation = await prepareProjectLineChanges({
    db: adminDb, activation, scheduledAt, appUrl: "https://seisakuboard.geki-curry.com",
  }).catch(() => ({ batches: 0, preparationErrors: 1, unresolvedAttendanceEvents: 0 }));
  const deliveries = await sendDueProjectLineChanges({
    db: adminDb, activation,
    send: (payload) => sendLinePushTextMessage({ ...payload, accessToken: lineChannelAccessToken.value() }),
  });
  const summary = { ...preparation, ...deliveries };
  if (summary.preparationErrors || deliveries.processing_error) {
    logger.error("project_line_change_notifications", summary);
  } else if (summary.unresolvedAttendanceEvents) {
    logger.warn("project_line_change_notifications", summary);
  } else {
    logger.info("project_line_change_notifications", summary);
  }
}

const projectLineScheduleOptions = {
  timeZone: "Asia/Tokyo",
  timeoutSeconds: 540,
  secrets: [lineChannelAccessToken],
};
export const sendDailyProjectLineChanges = onSchedule(
  { ...projectLineScheduleOptions, schedule: "0 20 * * *" },
  (event) => runProjectLineSchedule(event.scheduleTime),
);
export const retryDailyProjectLineChanges = onSchedule(
  { ...projectLineScheduleOptions, schedule: "*/10 * * * *" },
  (event) => runProjectLineSchedule(event.scheduleTime),
);
