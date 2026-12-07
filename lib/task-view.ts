import type { ProductionSectionSlug, ProductionTaskView } from "./production-task-view.ts";
import { isTaskRelatedView, type TaskRelatedView } from "./task-related-views.ts";

export type TaskProgressStatus = "not-started" | "in-progress" | "complete" | "on-hold";
export type TaskDeadlineWarning = "none" | "within14Days" | "within7Days" | "overdue";
export type TaskListFilter = "all" | "mine" | "incomplete" | "due-soon";
export type TaskSectionFilter = ProductionSectionSlug | "all" | "other";
export type TaskProgressFilter = TaskProgressStatus | "all";
export type TaskSortOption = "deadline-asc" | "deadline-desc" | "progress" | "section";
export type TaskListPreferences = {
  query: string;
  filter: TaskListFilter;
  section: TaskSectionFilter;
  progress: TaskProgressFilter;
  sort: TaskSortOption;
};
type TaskViewer = { uid?: string; displayName?: string } | null;
export type { ProductionSectionSlug };
export type TaskCreateInput = {
  title: string;
  stage: string;
  category_parent: string;
  category_child: string;
  dueDate: string;
  status: TaskProgressStatus;
  priority: TaskPriority;
  assigneeUid: string;
  assigneeName: string;
  note: string;
  relatedView: TaskRelatedView | "";
};

export type TaskPriority = "low" | "normal" | "high";

export const TASK_STATUS_LABELS: Record<TaskProgressStatus, string> = {
  "not-started": "未着手",
  "in-progress": "進行中",
  complete: "完了",
  "on-hold": "保留",
};

export const TASK_WARNING_LABELS: Record<Exclude<TaskDeadlineWarning, "none">, string> = {
  within14Days: "14日以内",
  within7Days: "7日以内",
  overdue: "期限超過",
};

export const TASK_PRIORITY_LABELS: Record<TaskPriority, string> = {
  low: "低",
  normal: "通常",
  high: "高",
};

export const TASK_SECTION_FILTER_OPTIONS: ReadonlyArray<{ value: TaskSectionFilter; label: string }> = [
  { value: "all", label: "すべて" },
  { value: "venue", label: "会場" },
  { value: "flyer", label: "チラシ・ポスター" },
  { value: "dm", label: "DM・折込" },
  { value: "web", label: "WEB／SNS" },
  { value: "tickets", label: "チケット" },
  { value: "reception", label: "当日受付" },
  { value: "accounting", label: "会計" },
  { value: "merchandise", label: "物販" },
  { value: "other", label: "その他" },
];

export const TASK_SORT_OPTIONS: ReadonlyArray<{ value: TaskSortOption; label: string }> = [
  { value: "deadline-asc", label: "期限が早い順" },
  { value: "deadline-desc", label: "期限が遅い順" },
  { value: "progress", label: "進捗順" },
  { value: "section", label: "セクション順" },
];

export const TASK_PROGRESS_FILTER_OPTIONS: ReadonlyArray<{ value: TaskProgressFilter; label: string }> = [
  { value: "all", label: "すべて" },
  ...(["not-started", "in-progress", "on-hold", "complete"] as const).map((value) => ({ value, label: TASK_STATUS_LABELS[value] })),
];

export const DEFAULT_TASK_LIST_PREFERENCES: Readonly<TaskListPreferences> = {
  query: "", filter: "all", section: "all", progress: "all", sort: "deadline-asc",
};
export const TASK_SEARCH_MAX_LENGTH = 200;

export function parseTaskListPreferences(value: string | null): Readonly<TaskListPreferences> {
  if (!value) return DEFAULT_TASK_LIST_PREFERENCES;
  try {
    const saved: unknown = JSON.parse(value);
    if (!saved || typeof saved !== "object" || Array.isArray(saved)) return DEFAULT_TASK_LIST_PREFERENCES;
    const { query, filter, ...options } = saved as Partial<TaskListPreferences>;
    const section = TASK_SECTION_FILTER_OPTIONS.find(({ value }) => value === options.section)?.value;
    const progress = TASK_PROGRESS_FILTER_OPTIONS.find(({ value }) => value === options.progress)?.value;
    const sort = TASK_SORT_OPTIONS.find(({ value }) => value === options.sort)?.value;
    if (
      typeof query !== "string" || query.length > TASK_SEARCH_MAX_LENGTH ||
      (filter !== "all" && filter !== "mine" && filter !== "incomplete" && filter !== "due-soon") ||
      !section || !progress || !sort
    ) return DEFAULT_TASK_LIST_PREFERENCES;
    return { query, filter, section, progress, sort };
  } catch {
    return DEFAULT_TASK_LIST_PREFERENCES;
  }
}

export function hasTaskListPreferences(preferences: TaskListPreferences): boolean {
  return Object.keys(DEFAULT_TASK_LIST_PREFERENCES).some((key) => {
    const field = key as keyof TaskListPreferences;
    return preferences[field] !== DEFAULT_TASK_LIST_PREFERENCES[field];
  });
}

const DAY_IN_MILLISECONDS = 24 * 60 * 60 * 1000;

export function buildTaskCreateInput(input: TaskCreateInput): TaskCreateInput | null {
  const title = input.title.trim();
  if (!title) return null;
  const dueDate = input.dueDate?.trim() ?? "";
  if (dueDate && !/^\d{4}-\d{2}-\d{2}$/.test(dueDate)) return null;
  const status = Object.hasOwn(TASK_STATUS_LABELS, input.status) ? input.status : "not-started";
  const priority = Object.hasOwn(TASK_PRIORITY_LABELS, input.priority) ? input.priority : "normal";
  if (input.relatedView && !isTaskRelatedView(input.relatedView)) return null;
  return {
    title,
    stage: input.stage.trim(),
    category_parent: input.category_parent.trim(),
    category_child: input.category_child.trim(),
    dueDate,
    status,
    priority,
    assigneeUid: input.assigneeUid?.trim() ?? "",
    assigneeName: input.assigneeName?.trim() ?? "",
    note: input.note?.trim() ?? "",
    relatedView: input.relatedView,
  };
}

export function getTaskProgressStatus(task: ProductionTaskView): TaskProgressStatus {
  return task.status;
}

export function getTaskDueDate(task: ProductionTaskView): string | null {
  return task.dueDate;
}

export function formatTaskDueDate(value: string | null): string {
  if (!value) return "—";
  const [, month, day] = value.split("-");
  return `${Number(month)}/${Number(day)}`;
}

export function getTaskAssignee(task: ProductionTaskView): string {
  return task.assignee ?? "未設定";
}

export function getTaskDeadlineWarning(task: ProductionTaskView, today: string): TaskDeadlineWarning {
  if (getTaskProgressStatus(task) === "complete") return "none";
  const dueDate = getTaskDueDate(task);
  if (!dueDate || !/^\d{4}-\d{2}-\d{2}$/.test(today)) return "none";
  const due = Date.parse(`${dueDate}T00:00:00Z`);
  const current = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(due) || !Number.isFinite(current)) return "none";
  const days = Math.round((due - current) / DAY_IN_MILLISECONDS);
  if (days < 0) return "overdue";
  if (days <= 7) return "within7Days";
  if (days <= 14) return "within14Days";
  return "none";
}

export function getTaskSection(task: ProductionTaskView) {
  return task.section;
}

const warningPriority: Record<TaskDeadlineWarning, number> = {
  none: 0,
  within14Days: 1,
  within7Days: 2,
  overdue: 3,
};

export function aggregateTaskWarning(tasks: readonly ProductionTaskView[], today: string): TaskDeadlineWarning {
  return tasks.reduce<TaskDeadlineWarning>((strongest, task) => {
    const warning = getTaskDeadlineWarning(task, today);
    return warningPriority[warning] > warningPriority[strongest] ? warning : strongest;
  }, "none");
}

export function sortTasksByDeadline(
  tasks: readonly ProductionTaskView[],
  direction: "asc" | "desc" = "asc"
): ProductionTaskView[] {
  return tasks.map((task, index) => ({ task, index })).sort((left, right) => {
    const leftDate = getTaskDueDate(left.task);
    const rightDate = getTaskDueDate(right.task);
    if (leftDate && rightDate && leftDate !== rightDate) {
      const compared = leftDate.localeCompare(rightDate);
      return direction === "asc" ? compared : -compared;
    }
    if (leftDate && !rightDate) return -1;
    if (!leftDate && rightDate) return 1;
    return left.index - right.index;
  }).map(({ task }) => task);
}

const progressOrder: Record<TaskProgressStatus, number> = {
  "in-progress": 0,
  "not-started": 1,
  "on-hold": 2,
  complete: 3,
};

export function sortTasks(
  tasks: readonly ProductionTaskView[],
  sort: TaskSortOption
): ProductionTaskView[] {
  if (sort === "deadline-desc") return sortTasksByDeadline(tasks, "desc");
  if (sort === "deadline-asc") return sortTasksByDeadline(tasks);
  if (sort === "section") {
    // Stable sort keeps deadline and input order within each roadmap section.
    return sortTasksByDeadline(tasks).sort((left, right) =>
      TASK_SECTION_FILTER_OPTIONS.findIndex(({ value }) => value === (left.section ?? "other")) -
      TASK_SECTION_FILTER_OPTIONS.findIndex(({ value }) => value === (right.section ?? "other"))
    );
  }

  return tasks.map((task, index) => ({ task, index })).sort((left, right) => {
    const leftRank = progressOrder[left.task.status] ?? Number.MAX_SAFE_INTEGER;
    const rightRank = progressOrder[right.task.status] ?? Number.MAX_SAFE_INTEGER;
    if (leftRank !== rightRank) return leftRank - rightRank;
    const leftDate = getTaskDueDate(left.task);
    const rightDate = getTaskDueDate(right.task);
    if (leftDate && rightDate && leftDate !== rightDate) return leftDate.localeCompare(rightDate);
    if (leftDate && !rightDate) return -1;
    if (!leftDate && rightDate) return 1;
    return left.index - right.index;
  }).map(({ task }) => task);
}

function matchesTaskListFilter(
  task: ProductionTaskView,
  filter: TaskListFilter,
  currentUser: TaskViewer,
  today: string
): boolean {
  if (filter === "incomplete") return getTaskProgressStatus(task) !== "complete";
  if (filter === "due-soon") return getTaskDeadlineWarning(task, today) !== "none";
  if (filter === "mine") {
    if (!currentUser) return false;
    return Boolean(
      (task.assigneeUid && task.assigneeUid === currentUser.uid) ||
      (currentUser.displayName && task.assignee === currentUser.displayName)
    );
  }
  return true;
}

export function filterTasks(
  tasks: readonly ProductionTaskView[],
  filter: TaskListFilter,
  currentUser: TaskViewer,
  today: string
): ProductionTaskView[] {
  return sortTasksByDeadline(tasks.filter((task) => matchesTaskListFilter(task, filter, currentUser, today)));
}

export function filterAndSortTasks(
  tasks: readonly ProductionTaskView[],
  filter: TaskListFilter,
  section: TaskSectionFilter,
  sort: TaskSortOption,
  currentUser: TaskViewer,
  today: string,
  { query = "", progress = "all" }: Partial<Pick<TaskListPreferences, "query" | "progress">> = {}
): ProductionTaskView[] {
  const exclusion = taskFilterExclusion({ filter, section, progress, query }, currentUser, today);
  const filtered = tasks.filter((task) => !exclusion(task));
  return sortTasks(filtered, sort);
}

export function taskFilterExclusion(
  { filter, section, progress, query }: Omit<TaskListPreferences, "sort">,
  currentUser: TaskViewer,
  today: string
) {
  const normalizedQuery = query.normalize("NFKC").trim().toLowerCase();
  return (task: ProductionTaskView): string | null => {
    if (!matchesTaskListFilter(task, filter, currentUser, today)) return "表示対象";
    if (section !== "all" && section !== (task.section ?? "other")) return "制作セクション";
    if (progress !== "all" && task.status !== progress) return "進捗状況";
    if (normalizedQuery && !task.title.normalize("NFKC").toLowerCase().includes(normalizedQuery)) return "タスク名検索";
    return null;
  };
}

export function hasConflictingTaskProgress({ filter, progress }: Pick<TaskListPreferences, "filter" | "progress">): boolean {
  return progress === "complete" && (filter === "incomplete" || filter === "due-soon");
}

export function getTokyoDateString(now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}
