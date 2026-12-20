import { cardTitle, isEstimate, PRIORITIES, type Column } from "./board-shared.ts";
import { read, type NotionPage } from "./notion.ts";
import { isRunning } from "./run-state.ts";

export const STATUS_TO_COLUMN: Record<string, Column> = {
  "To-Do's": "backlog", "This week": "week", "In progress": "doing", Running: "doing", Waiting: "waiting", "Needs review": "waiting", Done: "done",
};
export const COLUMN_TO_STATUS: Record<Column, string> = { backlog: "To-Do's", week: "This week", doing: "In progress", waiting: "Waiting", done: "Done" };

export const TASK_PROPERTIES = { name: "Name", status: "Status", area: "Project", project: "Linked project", parent: "Parent", agent: "Agent", request: "Request", result: "Result", completed: "Completed", priority: "Priority", estimate: "Estimate", due: "Due", schedule: "Schedule", pullRequest: "Pull Request", contextUrl: "Context URL" };
export const INTERRUPTED = "Run interrupted: the Command Center restarted while this was running. Press Run again.";

export const taskStatus = (page: NotionPage) => read.status(page, TASK_PROPERTIES.status) || COLUMN_TO_STATUS.backlog;
export const taskPriority = (page: NotionPage) => {
  const name = read.select(page, TASK_PROPERTIES.priority);
  return PRIORITIES.find(x => x.toLowerCase() === name?.trim().toLowerCase());
};
export const taskDue = (page: NotionPage) => read.date(page, TASK_PROPERTIES.due)?.slice(0, 10) || undefined;
export const taskEstimate = (page: NotionPage) => {
  const value = read.number(page, TASK_PROPERTIES.estimate);
  return isEstimate(value) ? value : undefined;
};

export function taskCardFields(page: NotionPage, { inProcess = true }: { inProcess?: boolean } = {}) {
  const notionStatus = taskStatus(page);
  const interrupted = (inProcess && notionStatus === "Running" && !isRunning(page.id))
    || (notionStatus === "Waiting" && read.text(page, TASK_PROPERTIES.result) === INTERRUPTED);
  const status = interrupted ? "Waiting" : notionStatus;
  return {
    id: page.id,
    ...cardTitle(read.title(page, TASK_PROPERTIES.name) || "(untitled)"),
    column: STATUS_TO_COLUMN[status] ?? "backlog",
    status,
    interrupted,
    priority: taskPriority(page),
    due: taskDue(page),
    lastEditedAt: Date.parse(page.last_edited_time),
  };
}
