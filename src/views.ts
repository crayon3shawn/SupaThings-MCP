export type DetailLevel = "compact" | "full";

type ItemType = "to-do" | "project" | "heading";
type ItemStatus = "incomplete" | "canceled" | "completed";
type StartBucket = "Inbox" | "Anytime" | "Someday" | "";

type ChecklistItem = {
  id: string;
  title: string;
  status: ItemStatus;
  stopDate: string | null;
};

type TaskLike = {
  id: string;
  type: ItemType;
  title: string;
  status: ItemStatus;
  trashed: boolean;
  notes: string;
  start: StartBucket;
  startDate: string | null;
  deadline: string | null;
  deadlineSuppressed: boolean;
  stopDate: string | null;
  created: string | null;
  modified: string | null;
  areaId: string | null;
  areaTitle: string | null;
  projectId: string | null;
  projectTitle: string | null;
  headingId: string | null;
  headingTitle: string | null;
  tags: string[];
  checklist: ChecklistItem[];
  index: number;
  todayIndex: number;
};

type AreaLike = {
  id: string;
  title: string;
  tags: string[];
};

type TagLike = {
  id: string;
  title: string;
  shortcut: string | null;
};

export function applyLimit<T>(items: T[], limit?: number): T[] {
  if (!limit || limit <= 0) return items;
  return items.slice(0, limit);
}

export function toCompactTask(task: TaskLike) {
  return {
    id: task.id,
    type: task.type,
    title: task.title,
    status: task.status,
    start: task.start,
    startDate: task.startDate,
    deadline: task.deadline,
    stopDate: task.stopDate,
    areaId: task.areaId,
    areaTitle: task.areaTitle,
    projectId: task.projectId,
    projectTitle: task.projectTitle,
    headingId: task.headingId,
    headingTitle: task.headingTitle,
  };
}

export function toFullTask(task: TaskLike, options?: { includeChecklist?: boolean }) {
  if (options?.includeChecklist === false) {
    return {
      ...task,
      checklist: [],
    };
  }

  return task;
}

export function toTaskView(
  task: TaskLike,
  detail: DetailLevel,
  options?: { includeChecklist?: boolean }
) {
  return detail === "full" ? toFullTask(task, options) : toCompactTask(task);
}

export function toCompactArea(area: AreaLike) {
  return {
    id: area.id,
    title: area.title,
    tags: area.tags,
  };
}

export function toCompactTag(tag: TagLike) {
  return {
    id: tag.id,
    title: tag.title,
    shortcut: tag.shortcut,
  };
}
