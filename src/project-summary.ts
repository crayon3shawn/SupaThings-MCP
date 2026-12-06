import { buildProjectStructure } from "./project-structure.js";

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

function todayDateOnly() {
  return new Date().toISOString().slice(0, 10);
}

function headingStatsFor(structure: ReturnType<typeof buildProjectStructure>) {
  return structure.headings.map((heading) => {
    const headingTodos = structure.todos.filter((todo) => todo.headingId === heading.id);
    const incomplete = headingTodos.filter((todo) => todo.status === "incomplete").length;
    const completed = headingTodos.filter((todo) => todo.status === "completed").length;
    const canceled = headingTodos.filter((todo) => todo.status === "canceled").length;

    return {
      headingId: heading.id,
      headingTitle: heading.title,
      todoCount: headingTodos.length,
      incomplete,
      completed,
      canceled,
    };
  });
}

function upcomingTasks(todos: TaskLike[], today: string) {
  return todos
    .filter(
      (todo) =>
        todo.status === "incomplete" &&
        ((todo.deadline !== null && todo.deadline >= today) ||
          (todo.startDate !== null && todo.startDate >= today))
    )
    .sort((a, b) => (a.deadline ?? a.startDate ?? "").localeCompare(b.deadline ?? b.startDate ?? ""))
    .slice(0, 5)
    .map((todo) => ({
      id: todo.id,
      title: todo.title,
      headingTitle: todo.headingTitle,
      startDate: todo.startDate,
      deadline: todo.deadline,
    }));
}

function overdueTasks(todos: TaskLike[], today: string) {
  return todos
    .filter(
      (todo) =>
        todo.status === "incomplete" &&
        todo.deadline !== null &&
        todo.deadline < today &&
        !todo.deadlineSuppressed
    )
    .slice(0, 5)
    .map((todo) => ({
      id: todo.id,
      title: todo.title,
      headingTitle: todo.headingTitle,
      deadline: todo.deadline,
    }));
}

function inferPlanningPriority(input: {
  overdueCount: number;
  withoutHeadingCount: number;
  emptyHeadingCount: number;
  incompleteCount: number;
}) {
  if (input.overdueCount > 0 || input.withoutHeadingCount >= 3) return "high";
  if (input.withoutHeadingCount > 0 || input.emptyHeadingCount > 0 || input.incompleteCount >= 8) {
    return "medium";
  }
  return "low";
}

export function summarizeProject(tasks: TaskLike[], projectUuid: string) {
  const today = todayDateOnly();
  const structure = buildProjectStructure(tasks, projectUuid);
  const headingDistribution = headingStatsFor(structure);

  const sortedByLoad = [...headingDistribution].sort(
    (a, b) => b.todoCount - a.todoCount || a.headingTitle.localeCompare(b.headingTitle)
  );
  const busiestHeading = sortedByLoad.find((entry) => entry.todoCount > 0) ?? null;
  const emptiestHeadings = headingDistribution.filter((entry) => entry.todoCount === 0);

  const completedTodos = structure.todos.filter((todo) => todo.status === "completed").length;
  const canceledTodos = structure.todos.filter((todo) => todo.status === "canceled").length;
  const incompleteTodos = structure.todos.filter((todo) => todo.status === "incomplete").length;
  const overdue = overdueTasks(structure.todos, today);
  const upcoming = upcomingTasks(structure.todos, today);
  const planningPriority = inferPlanningPriority({
    overdueCount: overdue.length,
    withoutHeadingCount: structure.todosWithoutHeading.length,
    emptyHeadingCount: emptiestHeadings.length,
    incompleteCount: incompleteTodos,
  });

  const observations: string[] = [];
  if (busiestHeading) {
    observations.push(
      `目前任務最集中的 heading 是「${busiestHeading.headingTitle}」（共 ${busiestHeading.todoCount} 個任務，${busiestHeading.incomplete} 個未完成）。`
    );
  }
  if (emptiestHeadings.length > 0) {
    observations.push(
      `有 ${emptiestHeadings.length} 個 heading 尚無任務：${emptiestHeadings.map((entry) => entry.headingTitle).join("、")}。`
    );
  }
  if (structure.todosWithoutHeading.length > 0) {
    observations.push(`有 ${structure.todosWithoutHeading.length} 個任務尚未歸屬任何 heading。`);
  }
  if (overdue.length > 0) {
    observations.push(`有 ${overdue.length} 個任務已逾期，需要處理。`);
  }
  if (upcoming.length > 0) {
    observations.push(`有 ${upcoming.length} 個任務即將到期或已啟動，需要確認。`);
  }
  if (observations.length === 0) {
    observations.push("專案結構看起來均衡，沒有明顯缺口。");
  }

  const nextActions: string[] = [];
  if (overdue.length > 0) {
    nextActions.push("優先處理或重新安排逾期任務。");
  }
  if (structure.todosWithoutHeading.length > 0) {
    nextActions.push("將未歸屬 heading 的任務分類，以維持結構的一致性。");
  }
  if (emptiestHeadings.length > 0) {
    nextActions.push("檢視空白 heading 是否仍有意義，或考慮填入下一步任務。");
  }
  if (upcoming.length > 0) {
    nextActions.push("確認即將到期的任務，確保反映專案的真實優先順序。");
  }
  if (!nextActions.length) {
    nextActions.push("以現有結構為基礎，繼續新增任務。");
  }

  const planningSignals = {
    planningPriority,
    hasOverdueWork: overdue.length > 0,
    hasUnassignedTasks: structure.todosWithoutHeading.length > 0,
    hasEmptyHeadings: emptiestHeadings.length > 0,
    isStructureBalanced:
      overdue.length === 0 &&
      structure.todosWithoutHeading.length === 0 &&
      emptiestHeadings.length === 0,
  };

  return {
    project: structure.compact.project,
    counts: {
      headings: structure.headings.length,
      todos: structure.todos.length,
      incompleteTodos,
      completedTodos,
      canceledTodos,
      todosWithoutHeading: structure.todosWithoutHeading.length,
      overdueTodos: overdue.length,
      upcomingTodos: upcoming.length,
    },
    headingDistribution,
    busiestHeading,
    emptyHeadings: emptiestHeadings,
    overdue,
    upcoming,
    planningSignals,
    observations,
    nextActions,
    summaryText: [
      `專案：${structure.project.title}。`,
      `共有 ${structure.headings.length} 個 heading、${structure.todos.length} 個任務。`,
      structure.todosWithoutHeading.length > 0
        ? `${structure.todosWithoutHeading.length} 個任務尚未歸屬 heading。`
        : "所有任務都已歸屬 heading。",
      overdue.length > 0
        ? `有 ${overdue.length} 個任務逾期。`
        : "沒有逾期任務。",
      busiestHeading
        ? `任務最集中的 heading 是「${busiestHeading.headingTitle}」。`
        : "目前尚無主導性的 heading。",
      `規劃優先度：${planningPriority}。`,
    ].join(" "),
  };
}
