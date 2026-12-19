/**
 * Mcode Todos — AI integration for the trusted worker (pluginApi 1.1).
 *
 * Registers on the worker bridge:
 *  - panel RPC `tasks.getAll` / `tasks.replace` — the panel pushes its full
 *    state here and reads it back on boot, so the worker store is the single
 *    source of truth for everything the AI sees;
 *  - the `@todos` mention provider (chat:mention): views / lists / tasks are
 *    offered as `@todos:` candidates and resolved to compact context text;
 *  - chat tools (chat:tools): `task_lists` / `task_list` / `task_get` /
 *    `task_summary` (readonly) and `task_create` / `task_update` /
 *    `task_delete` (write — the host routes those through its approval card).
 *
 * Every AI mutation is applied to the worker store first, then broadcast to
 * the panel as a `tasks.changed` event carrying the ops, so an open panel can
 * apply them without clobbering in-progress UI edits.
 *
 * Pure Node; `bridge` is the object `workerRunner` passes to `activate`.
 */
import {
  advanceScheduleForRepeat,
  buildSummary,
  coerceDate,
  coerceTime,
  completedMs,
  countSubtasks,
  findById,
  flattenTasks,
  isOverdue,
  normalizeNode,
  priorityToName,
  resolveList,
  resolveProject,
  resolveRange,
  scheduleInRange,
  todayYMD,
  uid,
  walkTasks,
} from "./tasks-store.mjs";

const PRIORITY_BY_NAME = { high: 0, medium: 1, low: 2, none: 3 };
const REPEAT_RULES = ["none", "daily", "weekdays", "weekly", "monthly"];
const SUGGESTED_TOOLS = ["task_list", "task_summary", "task_create", "task_update", "task_delete"];

const TEXT = {
  zh: {
    views: "视图",
    lists: "清单",
    tasks: "任务",
    viewToday: "今天",
    viewWeek: "本周",
    viewOverdue: "逾期",
    viewOpen: "全部未完成",
    openCount: (n) => `${n} 个未完成`,
    noTasks: "暂无任务",
    done: "已完成",
    overdueBadge: "逾期",
    taskDetailTitle: "任务",
    listLabel: "清单",
    scheduleLabel: "排期",
    repeatLabel: "重复",
    tagsLabel: "标签",
    priorityLabel: "优先级",
    statusLabel: "状态",
    subtasksLabel: "子任务",
    notesLabel: "备注",
    openStatus: "未完成",
    noNotes: "(空)",
    byList: "按清单",
    descs: {
      task_lists: "列出待办清单(分组)及每个清单的未完成/已完成任务数。创建任务前可用它确认清单的 id 或名称。",
      task_list:
        "查询待办任务:可按清单、标签、状态、截止日期范围、关键词筛选。默认只返回未完成任务并按截止日期排序。需要总结一段时间的工作时优先用 task_summary。",
      task_get: "按 id 读取单个任务的完整信息(含备注与子任务)。",
      task_summary:
        "生成一段时间内的待办总结(统计表 + Markdown 摘要):本期完成的任务(附备注摘录)、进行中/排期、逾期、新建与标签分布。用户说「总结一下这一周做了什么」「上周完成了哪些任务」「本周功能总结」时用这个工具。默认统计本周(周一起算)。",
      task_create:
        "创建一个待办任务。可指定清单(id 或名称,默认收集箱)、优先级、标签、开始/截止日期时间、重复规则、Markdown 备注;也可作为某个任务的子任务创建,或关联到某个 Mcode 项目。",
      task_update:
        "更新任务:修改标题、备注、清单、优先级、标签、日期时间、重复规则、完成状态(done),或移动为某任务的子任务(parentId)/提升为顶层任务(parentId 设为 null)。重复任务标记完成时会自动顺延到下一次。",
      task_delete: "删除任务(连同其全部子任务)。删除后不可恢复,请确认用户意图后再调用。",
    },
  },
  en: {
    views: "Views",
    lists: "Lists",
    tasks: "Tasks",
    viewToday: "Today",
    viewWeek: "This week",
    viewOverdue: "Overdue",
    viewOpen: "All open",
    openCount: (n) => `${n} open`,
    noTasks: "No tasks",
    done: "Done",
    overdueBadge: "Overdue",
    taskDetailTitle: "Task",
    listLabel: "List",
    scheduleLabel: "Schedule",
    repeatLabel: "Repeat",
    tagsLabel: "Tags",
    priorityLabel: "Priority",
    statusLabel: "Status",
    subtasksLabel: "Subtasks",
    notesLabel: "Notes",
    openStatus: "Open",
    noNotes: "(empty)",
    byList: "By list",
    descs: {
      task_lists: "List todo lists (groups) with open/done task counts. Use it to confirm a list id or name before creating tasks.",
      task_list:
        "Query todo tasks; filter by list, tag, status, due-date range or keyword. Defaults to open tasks sorted by due date. Prefer task_summary when the user wants a summary of a period.",
      task_get: "Read one task in full (notes and subtasks included) by id.",
      task_summary:
        "Build a todo summary for a period (stats table + Markdown digest): tasks completed in the period (with note excerpts), in progress / scheduled, overdue, newly created, and tag distribution. Use it when the user asks to summarize this week's work, what got done last week, etc. Defaults to the current week (Monday-based).",
      task_create:
        "Create a todo task. Optionally set list (id or name, default Inbox), priority, tags, start/due date-time, repeat rule, Markdown notes; create it as a subtask of another task, or link it to an Mcode project.",
      task_update:
        "Update a task: title, notes, list, priority, tags, date-time, repeat rule, done state, or move it under another task (parentId) / promote it to top level (parentId = null). Completing a repeating task advances its schedule.",
      task_delete: "Delete a task together with all of its subtasks. This cannot be undone — confirm the user's intent first.",
    },
  },
};

function jsonResult(value) {
  return { content: JSON.stringify(value, null, 1) };
}

function errorResult(message) {
  return { content: message, isError: true };
}

/** Tags are stored without the leading `#` (the panel strips it on input too). */
function normalizeTags(raw) {
  if (!Array.isArray(raw)) return null;
  return Array.from(
    new Set(
      raw
        .filter((t) => typeof t === "string")
        .map((t) => t.trim().replace(/^#+/, ""))
        .filter(Boolean),
    ),
  );
}

/** Compact task shape for list-style results. */
function compactTask(node, lists, parent) {
  const sub = countSubtasks(node);
  return {
    id: node.id,
    title: node.title,
    list: lists.find((l) => l.id === node.listId)?.name ?? node.listId,
    listId: node.listId,
    priority: priorityToName(node.priority),
    tags: node.tags,
    done: node.done,
    startDate: node.startDate || undefined,
    startTime: node.startTime || undefined,
    dueDate: node.dueDate || undefined,
    dueTime: node.dueTime || undefined,
    repeat: node.repeat !== "none" ? node.repeat : undefined,
    ...(parent ? { parentId: parent.id, parentTitle: parent.title } : {}),
    ...(sub.total > 0 ? { subtasks: `${sub.done}/${sub.total}` } : {}),
    createdAt: node.createdAt,
    updatedAt: node.updatedAt,
    ...(completedMs(node) ? { completedAt: completedMs(node) } : {}),
  };
}

function listNames(lists) {
  return lists.map((l) => `${l.id}(${l.name})`).join(", ");
}

function parentOf(entry) {
  return entry && entry.parent ? { id: entry.parent.id, title: entry.parent.title } : null;
}

/** Sort: open first, then dated by start asc (undated last), then priority. */
function sortForListing(nodes) {
  const startOf = (n) => n.startDate || n.dueDate || "9999-12-31";
  return [...nodes].sort((a, b) => {
    if (a.done !== b.done) return a.done ? 1 : -1;
    const sa = startOf(a);
    const sb = startOf(b);
    if (sa !== sb) return sa < sb ? -1 : 1;
    if (a.priority !== b.priority) return a.priority - b.priority;
    return b.updatedAt - a.updatedAt;
  });
}

function matchesQuery(node, q) {
  if (!q) return true;
  const hay = `${node.title}\n${node.notes}\n${node.tags.join(" ")}`.toLowerCase();
  return hay.includes(q);
}

/** Apply list/tag/status/date filters to a flat node list. */
function filterNodes(nodes, args, lists, today) {
  const list = args.list ? resolveList(lists, args.list) : null;
  if (args.list && !list) return { error: `Unknown list "${args.list}". Available: ${listNames(lists)}` };
  const tag = typeof args.tag === "string" && args.tag.trim() ? args.tag.trim().replace(/^#/, "") : "";
  const status = args.status === "done" || args.status === "all" ? args.status : "open";
  const from = coerceDate(args.from);
  const to = coerceDate(args.to);
  const q = typeof args.search === "string" ? args.search.trim().toLowerCase() : "";
  const due = typeof args.due === "string" ? args.due : "";
  const out = nodes.filter((n) => {
    if (list && n.listId !== list.id) return false;
    if (tag && !n.tags.some((t) => t.toLowerCase() === tag.toLowerCase())) return false;
    if (status === "open" && n.done) return false;
    if (status === "done" && !n.done) return false;
    if (from || to) {
      const f = from || to || today;
      const t = to || from || today;
      if (!scheduleInRange(n, f <= t ? f : t, f <= t ? t : f)) return false;
    }
    if (due) {
      const end = n.dueDate || n.startDate || "";
      if (due === "today" && end !== today) return false;
      if (due === "week") {
        const r = resolveRange({ range: "this_week" }, today);
        if (!end || end < r.from || end > r.to) return false;
      }
      if (due === "overdue" && !isOverdue(n, today)) return false;
      if (due === "unscheduled" && end) return false;
    }
    return matchesQuery(n, q);
  });
  return { nodes: out };
}

/* ── Markdown renderers for the @todos mention ── */

function renderTaskListMarkdown(nodes, lists, T, { withNotes = false, max = 60, title = "" } = {}) {
  const lines = [];
  if (title) lines.push(`# ${title}`, "");
  if (nodes.length === 0) {
    lines.push(T.noTasks);
    return lines.join("\n");
  }
  const byList = new Map();
  for (const n of nodes) {
    if (!byList.has(n.listId)) byList.set(n.listId, []);
    byList.get(n.listId).push(n);
  }
  for (const [listId, items] of byList) {
    lines.push(`## ${lists.find((l) => l.id === listId)?.name ?? listId}(${items.length})`);
    for (const n of items.slice(0, max)) {
      const meta = [];
      if (n.startDate || n.dueDate) meta.push(n.startDate && n.dueDate && n.startDate !== n.dueDate ? `${n.startDate || "…"} ~ ${n.dueDate || "…"}` : n.dueDate || n.startDate);
      if (n.priority === 0) meta.push(T.priorityLabel + ": " + priorityToName(n.priority));
      if (n.tags.length) meta.push(n.tags.map((t) => `#${t}`).join(" "));
      lines.push(`- [${n.done ? "x" : " "}] ${n.title}${meta.length ? ` (${meta.join(" · ")})` : ""}`);
      if (withNotes && n.notes.trim()) {
        const ex = n.notes.replace(/\s+/g, " ").trim();
        lines.push(`  - ${T.notesLabel}: ${ex.length > 200 ? `${ex.slice(0, 200)}…` : ex}`);
      }
    }
    lines.push("");
  }
  return lines.join("\n").trimEnd();
}

function renderTaskMarkdown(entry, lists, T) {
  const n = entry.node;
  const lines = [`# ${n.title}`, ""];
  const meta = [
    `${T.listLabel}: ${lists.find((l) => l.id === n.listId)?.name ?? n.listId}`,
    `${T.statusLabel}: ${n.done ? T.done : T.openStatus}`,
    `${T.priorityLabel}: ${priorityToName(n.priority)}`,
  ];
  const start = [n.startDate, n.startTime].filter(Boolean).join(" ");
  const end = [n.dueDate, n.dueTime].filter(Boolean).join(" ");
  if (start || end) meta.push(`${T.scheduleLabel}: ${start && end && start !== end ? `${start} ~ ${end}` : end || start}`);
  if (n.repeat !== "none") meta.push(`${T.repeatLabel}: ${n.repeat}`);
  if (n.tags.length) meta.push(`${T.tagsLabel}: ${n.tags.map((t) => `#${t}`).join(" ")}`);
  if (entry.parent) meta.push(`${T.subtasksLabel} › ${entry.parent.title}`);
  lines.push(meta.join(" · "), "");
  lines.push(`${T.notesLabel}:`, n.notes.trim() || T.noNotes, "");
  const walk = (node, depth) => {
    for (const c of node.children ?? []) {
      lines.push(`${"  ".repeat(depth)}- [${c.done ? "x" : " "}] ${c.title}`);
      walk(c, depth + 1);
    }
  };
  if (n.children.length) {
    lines.push(`${T.subtasksLabel}:`);
    walk(n, 0);
  }
  return lines.join("\n").trimEnd();
}

/* ── Registration ── */

/**
 * @param {object} bridge worker bridge (`panels`, `mentions`, `tools`, `host`, `log`)
 * @param {{ store: ReturnType<typeof import("./tasks-store.mjs").createTaskStore>, locale?: "zh" | "en", getDefaultPriority: () => number, log?: { warn(msg: string): void, error(msg: string): void } }} deps
 */
export function registerTasksAi(bridge, deps) {
  const { store } = deps;
  const locale = deps.locale === "en" ? "en" : "zh";
  const T = TEXT[locale];
  const log = deps.log ?? { warn() {}, error() {} };

  /** Read-only snapshot of the store (loads from KV on first use). */
  async function snapshot() {
    const res = await store.read((mem) => ({
      tasks: mem.tasks,
      lists: mem.lists,
      initialized: mem.initialized,
    }));
    return res;
  }

  async function listProjects() {
    try {
      const res = await bridge.host.call("project.list");
      return Array.isArray(res?.projects) ? res.projects : [];
    } catch {
      return [];
    }
  }

  function emitOps(rev, ops) {
    bridge.panels.emit("tasks.changed", { rev, source: "ai", ops });
  }

  /* ── Panel ⇄ worker sync RPC ── */

  bridge.panels.handle("tasks.getAll", async () => {
    const res = await store.getAll();
    return res;
  });

  bridge.panels.handle("tasks.replace", async (params) => {
    const res = await store.replace({
      payload: params?.payload,
      baseRev: typeof params?.baseRev === "number" ? params.baseRev : undefined,
    });
    if (res.merged) {
      // The panel pushed on a stale revision; hand back the merged result so
      // its UI catches up with AI edits made in the meantime.
      bridge.panels.emit("tasks.changed", { rev: res.rev, source: "merge", payload: res.payload });
    }
    return { ok: true, rev: res.rev, merged: res.merged };
  });

  /* ── @todos mention provider ── */

  const views = [
    { id: "view:today", label: T.viewToday, detail: T.viewToday },
    { id: "view:week", label: T.viewWeek, detail: T.viewWeek },
    { id: "view:overdue", label: T.viewOverdue, detail: T.viewOverdue },
    { id: "view:open", label: T.viewOpen, detail: T.viewOpen },
  ];

  function nodesForView(viewId, tasks, today) {
    const all = flattenTasks(tasks);
    switch (viewId) {
      case "view:today":
        return all.filter((n) => !n.done && ((n.dueDate || n.startDate) === today || (n.startDate && n.dueDate && n.startDate <= today && today <= n.dueDate)));
      case "view:overdue":
        return all.filter((n) => isOverdue(n, today));
      case "view:open":
        return all.filter((n) => !n.done);
      default:
        return all;
    }
  }

  if (bridge.mentions && typeof bridge.mentions.register === "function") {
    bridge.mentions.register("todos", {
      async search(query, opts) {
        const limit = Math.min(Math.max(Number(opts?.limit) || 20, 1), 50);
        const q = String(query ?? "").trim().toLowerCase();
        const snap = await snapshot();
        const lists = snap.lists;
        const today = todayYMD();
        const out = [];

        for (const v of views) {
          if (q && !v.label.toLowerCase().includes(q)) continue;
          out.push({ id: v.id, label: v.label, group: T.views });
        }
        for (const l of lists) {
          if (q && !`${l.name} ${l.id}`.toLowerCase().includes(q)) continue;
          const open = flattenTasks(snap.tasks).filter((n) => n.listId === l.id && !n.done).length;
          out.push({
            id: `list:${l.id}`,
            label: l.id === "inbox" ? (locale === "en" ? "Inbox" : "收集箱") : l.name,
            detail: T.openCount(open),
            group: T.lists,
          });
        }
        if (q) {
          const hits = sortForListing(flattenTasks(snap.tasks).filter((n) => matchesQuery(n, q))).slice(0, 8);
          for (const n of hits) {
            const parent = findById(n.id, snap.tasks)?.parent;
            const listName = lists.find((l) => l.id === n.listId)?.name;
            out.push({
              id: `task:${n.id}`,
              label: n.title,
              detail: [listName, n.dueDate || n.startDate].filter(Boolean).join(" · ") || (parent ? `› ${parent.title}` : ""),
              group: T.tasks,
              ...(n.done
                ? { badge: { text: T.done, tone: "success" } }
                : isOverdue(n, today)
                  ? { badge: { text: T.overdueBadge, tone: "danger" } }
                  : {}),
            });
          }
        }
        return out.slice(0, limit);
      },

      async resolve(id) {
        const snap = await snapshot();
        const lists = snap.lists;
        const today = todayYMD();
        const key = String(id ?? "");

        if (key.startsWith("view:")) {
          const view = views.find((v) => v.id === key);
          if (!view) return { contextText: T.noTasks };
          if (key === "view:week") {
            const range = resolveRange({ range: "this_week" }, today, locale);
            const summary = buildSummary({ tasks: snap.tasks, lists, range, today, locale });
            return { contextText: summary.markdown, summary: `${view.label} · ${summary.totals.completed}/${summary.totals.open}`, suggestedTools: SUGGESTED_TOOLS };
          }
          const nodes = sortForListing(nodesForView(key, snap.tasks, today));
          return {
            contextText: renderTaskListMarkdown(nodes, lists, T, { title: `${T.tasks} · ${view.label}` }),
            summary: `${view.label} · ${nodes.length}`,
            suggestedTools: SUGGESTED_TOOLS,
          };
        }

        if (key.startsWith("list:")) {
          const listId = key.slice(5);
          const list = lists.find((l) => l.id === listId);
          if (!list) return { contextText: `Unknown list: ${listId}` };
          const nodes = sortForListing(flattenTasks(snap.tasks).filter((n) => n.listId === listId && !n.done));
          return {
            contextText: renderTaskListMarkdown(nodes, lists, T, { title: `${T.lists} · ${list.name}` }),
            summary: `${list.name} · ${nodes.length}`,
            suggestedTools: SUGGESTED_TOOLS,
          };
        }

        if (key.startsWith("task:")) {
          const entry = findById(key.slice(5), snap.tasks);
          if (!entry) return { contextText: `Task not found: ${key.slice(5)}` };
          return {
            contextText: renderTaskMarkdown(entry, lists, T),
            summary: entry.node.title,
            suggestedTools: SUGGESTED_TOOLS,
          };
        }

        return { contextText: T.noTasks };
      },
    });
  }

  /* ── Chat tools ── */

  if (!bridge.tools || typeof bridge.tools.register !== "function") return;

  bridge.tools.register(
    {
      name: "task_lists",
      description: T.descs.task_lists,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      riskLevel: "readonly",
      activation: "always",
    },
    async () => {
      const snap = await snapshot();
      const all = flattenTasks(snap.tasks);
      const lists = snap.lists.map((l) => ({
        id: l.id,
        name: l.id === "inbox" ? (locale === "en" ? "Inbox" : "收集箱") : l.name,
        open: all.filter((n) => n.listId === l.id && !n.done).length,
        done: all.filter((n) => n.listId === l.id && n.done).length,
      }));
      return jsonResult({ lists, total: { open: all.filter((n) => !n.done).length, done: all.filter((n) => n.done).length } });
    },
  );

  bridge.tools.register(
    {
      name: "task_list",
      description: T.descs.task_list,
      inputSchema: {
        type: "object",
        properties: {
          list: { type: "string", description: locale === "en" ? "List id or name (omit = all lists)" : "清单 id 或名称(不传 = 全部清单)" },
          tag: { type: "string", description: locale === "en" ? "Tag (without #)" : "标签(不带 #)" },
          status: { type: "string", enum: ["open", "done", "all"], description: locale === "en" ? "Default open" : "默认 open(未完成)" },
          due: {
            type: "string",
            enum: ["today", "week", "overdue", "unscheduled", "any"],
            description: locale === "en" ? "Due-date bucket filter" : "按截止日期筛选:today / week(本周)/ overdue(逾期)/ unscheduled(无日期)",
          },
          from: { type: "string", description: "YYYY-MM-DD. Range start; tasks whose schedule overlaps [from, to] match" },
          to: { type: "string", description: "YYYY-MM-DD. Range end" },
          search: { type: "string", description: locale === "en" ? "Keyword over title / notes / tags" : "标题、备注、标签关键词" },
          includeNotes: { type: "boolean", description: locale === "en" ? "Include a notes excerpt per task (default false)" : "是否附带备注摘录(默认 false)" },
          limit: { type: "integer", minimum: 1, maximum: 200, description: locale === "en" ? "Max tasks to return (default 50)" : "最多返回条数(默认 50)" },
        },
        additionalProperties: false,
      },
      riskLevel: "readonly",
      activation: "always",
    },
    async (args) => {
      const snap = await snapshot();
      const today = todayYMD();
      const walked = walkTasks(snap.tasks);
      const { nodes, error } = filterNodes(walked.map((w) => w.node), args ?? {}, snap.lists, today);
      if (error) return errorResult(error);
      const sorted = sortForListing(nodes);
      const limit = Math.min(Math.max(Number(args?.limit) || 50, 1), 200);
      const includeNotes = args?.includeNotes === true;
      const tasks = sorted.slice(0, limit).map((n) => {
        const entry = walked.find((w) => w.node === n);
        const c = compactTask(n, snap.lists, parentOf(entry));
        if (includeNotes && n.notes.trim()) {
          const ex = n.notes.replace(/\s+/g, " ").trim();
          c.notesExcerpt = ex.length > 300 ? `${ex.slice(0, 300)}…` : ex;
        }
        return c;
      });
      return jsonResult({ today, count: nodes.length, returned: tasks.length, tasks });
    },
  );

  bridge.tools.register(
    {
      name: "task_get",
      description: T.descs.task_get,
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", description: "Task id" } },
        required: ["id"],
        additionalProperties: false,
      },
      riskLevel: "readonly",
      activation: "always",
    },
    async (args) => {
      const id = String(args?.id ?? "").trim();
      if (!id) return errorResult("id is required");
      const snap = await snapshot();
      const entry = findById(id, snap.tasks);
      if (!entry) return errorResult(`Task "${id}" not found`);
      const n = entry.node;
      return jsonResult({
        task: {
          ...n,
          list: snap.lists.find((l) => l.id === n.listId)?.name ?? n.listId,
          subtaskCount: countSubtasks(n),
        },
        parent: parentOf(entry),
      });
    },
  );

  bridge.tools.register(
    {
      name: "task_summary",
      description: T.descs.task_summary,
      inputSchema: {
        type: "object",
        properties: {
          range: {
            type: "string",
            enum: ["today", "this_week", "last_week", "this_month", "last_month", "all"],
            description: locale === "en" ? "Period to summarize (default this_week, Monday-based). Use from/to for a custom range." : "统计范围,默认 this_week(周一起算);自定义范围请用 from/to",
          },
          from: { type: "string", description: "YYYY-MM-DD. Custom range start (overrides range)" },
          to: { type: "string", description: "YYYY-MM-DD. Custom range end (overrides range)" },
          list: { type: "string", description: locale === "en" ? "Restrict to one list (id or name)" : "只统计某个清单(id 或名称)" },
          tag: { type: "string", description: locale === "en" ? "Restrict to one tag" : "只统计带某标签的任务" },
          includeNotes: { type: "boolean", description: locale === "en" ? "Include a notes excerpt for completed tasks (default true)" : "已完成任务是否附备注摘录(默认 true)" },
          noteExcerptChars: { type: "integer", minimum: 40, maximum: 2000, description: locale === "en" ? "Notes excerpt length in chars (default 240)" : "备注摘录长度(默认 240 字)" },
        },
        additionalProperties: false,
      },
      riskLevel: "readonly",
      activation: "always",
    },
    async (args) => {
      const snap = await snapshot();
      const lists = snap.lists;
      const today = todayYMD();
      const range = resolveRange(
        { range: args?.range, from: args?.from, to: args?.to },
        today,
        locale,
      );
      // Optional list / tag restriction: keep tree shape, drop non-matching branches.
      const list = args?.list ? resolveList(lists, args.list) : null;
      if (args?.list && !list) return errorResult(`Unknown list "${args.list}". Available: ${listNames(lists)}`);
      const tag = typeof args?.tag === "string" && args.tag.trim() ? args.tag.trim().replace(/^#/, "").toLowerCase() : "";
      const restrict = (nodes) =>
        nodes
          .map((n) => {
            const keep = (!list || n.listId === list.id) && (!tag || n.tags.some((t) => t.toLowerCase() === tag));
            if (!keep) return null;
            return n;
          })
          .filter(Boolean);
      const tasks = list || tag ? restrict(snap.tasks) : snap.tasks;
      const summary = buildSummary({
        tasks,
        lists,
        range,
        today,
        locale,
        noteExcerptChars: Math.min(Math.max(Number(args?.noteExcerptChars) || 240, 40), 2000),
      });
      const md = args?.includeNotes === false
        ? summary.markdown.replace(/\n    - [^\n]*\n/g, "\n")
        : summary.markdown;
      return { content: md };
    },
  );

  bridge.tools.register(
    {
      name: "task_create",
      description: T.descs.task_create,
      inputSchema: {
        type: "object",
        properties: {
          title: { type: "string", description: locale === "en" ? "Task title (required)" : "任务标题(必填)" },
          notes: { type: "string", description: locale === "en" ? "Markdown notes: requirements, acceptance criteria, links…" : "Markdown 备注:需求、验收标准、链接等" },
          list: { type: "string", description: locale === "en" ? "List id or name (default Inbox)" : "清单 id 或名称(默认收集箱)" },
          priority: { type: "string", enum: ["high", "medium", "low", "none"], description: locale === "en" ? "Default: the plugin's default priority" : "默认取插件设置的默认优先级" },
          tags: { type: "array", items: { type: "string" }, description: locale === "en" ? "Tags (without #)" : "标签(不带 #)" },
          startDate: { type: "string", description: "YYYY-MM-DD" },
          startTime: { type: "string", description: "HH:mm" },
          dueDate: { type: "string", description: "YYYY-MM-DD" },
          dueTime: { type: "string", description: "HH:mm" },
          repeat: { type: "string", enum: REPEAT_RULES, description: locale === "en" ? "Default none" : "默认 none" },
          parentId: { type: "string", description: locale === "en" ? "Create as a subtask of this task id" : "作为该任务 id 的子任务创建" },
          project: { type: "string", description: locale === "en" ? "Link to an Mcode project (id, name or path prefix)" : "关联的 Mcode 项目(id、名称或路径前缀)" },
        },
        required: ["title"],
        additionalProperties: false,
      },
      riskLevel: "write",
      activation: "always",
    },
    async (args, ctx) => {
      const title = String(args?.title ?? "").trim();
      if (!title) return errorResult(locale === "en" ? "title is required" : "title 不能为空");
      const listInput = typeof args?.list === "string" ? args.list.trim() : "";
      const priority =
        args?.priority !== undefined && args.priority !== null
          ? PRIORITY_BY_NAME[String(args.priority)] ?? deps.getDefaultPriority()
          : deps.getDefaultPriority();
      const repeat = REPEAT_RULES.includes(args?.repeat) ? args.repeat : "none";
      const tags = normalizeTags(args?.tags) ?? [];
      let projectId = null;
      if (typeof args?.project === "string" && args.project.trim()) {
        const projects = await listProjects();
        const proj = resolveProject(projects, args.project);
        if (!proj) {
          return errorResult(
            locale === "en"
              ? `Project "${args.project}" not found. Known projects: ${projects.map((p) => p.name).join(", ") || "(none)"}`
              : `未找到项目「${args.project}」。已知项目:${projects.map((p) => p.name).join("、") || "(无)"}`,
          );
        }
        projectId = proj.id;
      }

      const res = await store.mutate(async (mem) => {
        let list = resolveList(mem.lists, listInput);
        if (listInput && !list) {
          return { skipPersist: true, error: `Unknown list "${listInput}". Available: ${listNames(mem.lists)}` };
        }
        let parentId = null;
        if (typeof args?.parentId === "string" && args.parentId.trim()) {
          const parentEntry = findById(args.parentId.trim(), mem.tasks);
          if (!parentEntry) {
            return { skipPersist: true, error: `Parent task "${args.parentId}" not found` };
          }
          parentId = parentEntry.node.id;
          // Subtasks inherit the parent's list unless one was asked for explicitly.
          if (!listInput) list = mem.lists.find((l) => l.id === parentEntry.node.listId) ?? list;
          parentEntry.node.updatedAt = Date.now();
        }
        const now = Date.now();
        const node = normalizeNode({
          id: uid("t"),
          title,
          listId: list?.id ?? "inbox",
          projectId,
          priority,
          done: false,
          startDate: coerceDate(args?.startDate),
          startTime: coerceTime(args?.startTime),
          dueDate: coerceDate(args?.dueDate),
          dueTime: coerceTime(args?.dueTime),
          repeat,
          tags,
          notes: typeof args?.notes === "string" ? args.notes : "",
          createdAt: now,
          updatedAt: now,
          createdBy: "ai",
          createdSessionId: ctx?.sessionId,
        });
        const parentEntry = parentId ? findById(parentId, mem.tasks) : null;
        if (parentEntry) parentEntry.node.children.push(node);
        else mem.tasks.unshift(node);
        return { task: node, parentId, list: mem.lists.find((l) => l.id === node.listId) ?? null };
      });

      if (res.error) return errorResult(res.error);
      emitOps(res.rev, [{ op: "create", task: res.task, parentId: res.parentId }]);
      return jsonResult({
        ok: true,
        task: { ...res.task, list: res.list?.name ?? res.task.listId, subtaskCount: 0 },
        parentId: res.parentId,
        rev: res.rev,
      });
    },
  );

  bridge.tools.register(
    {
      name: "task_update",
      description: T.descs.task_update,
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Task id" },
          title: { type: "string" },
          notes: { type: "string", description: locale === "en" ? "Replaces the whole notes (Markdown)" : "替换整段备注(Markdown)" },
          list: { type: "string", description: locale === "en" ? "Move to this list (id or name)" : "移动到该清单(id 或名称)" },
          priority: { type: "string", enum: ["high", "medium", "low", "none"] },
          tags: { type: "array", items: { type: "string" }, description: locale === "en" ? "Replace all tags" : "替换全部标签" },
          addTags: { type: "array", items: { type: "string" }, description: locale === "en" ? "Tags to add" : "要添加的标签" },
          removeTags: { type: "array", items: { type: "string" }, description: locale === "en" ? "Tags to remove" : "要移除的标签" },
          startDate: { type: "string", description: "YYYY-MM-DD (\"\" clears)" },
          startTime: { type: "string", description: "HH:mm (\"\" clears)" },
          dueDate: { type: "string", description: "YYYY-MM-DD (\"\" clears)" },
          dueTime: { type: "string", description: "HH:mm (\"\" clears)" },
          repeat: { type: "string", enum: REPEAT_RULES },
          done: { type: "boolean", description: locale === "en" ? "Mark complete / reopen. Repeating tasks advance to the next occurrence instead of closing." : "标记完成 / 重新打开。重复任务标记完成会顺延到下一次而不是关闭。" },
          parentId: { type: ["string", "null"], description: locale === "en" ? "Move under this task; null promotes to top level" : "移动为该任务的子任务;null 提升为顶层任务" },
        },
        required: ["id"],
        additionalProperties: false,
      },
      riskLevel: "write",
      activation: "always",
    },
    async (args) => {
      const id = String(args?.id ?? "").trim();
      if (!id) return errorResult("id is required");
      if (args?.priority !== undefined && args.priority !== null && !(String(args.priority) in PRIORITY_BY_NAME)) {
        return errorResult(`Invalid priority "${args.priority}" (high | medium | low | none)`);
      }
      if (args?.repeat !== undefined && !REPEAT_RULES.includes(args.repeat)) {
        return errorResult(`Invalid repeat "${args.repeat}" (${REPEAT_RULES.join(" | ")})`);
      }

      const res = await store.mutate(async (mem) => {
        const found = findById(id, mem.tasks);
        if (!found) return { skipPersist: true, error: `Task "${id}" not found` };
        const t = found.node;
        const now = Date.now();
        const changed = [];
        const set = (key, value) => {
          if (t[key] !== value) {
            t[key] = value;
            changed.push(key);
          }
        };

        if (args.title !== undefined) {
          const title = String(args.title).trim();
          if (!title) return { skipPersist: true, error: locale === "en" ? "title cannot be empty" : "title 不能为空" };
          set("title", title);
        }
        if (args.notes !== undefined) set("notes", String(args.notes));
        if (args.list !== undefined) {
          const list = resolveList(mem.lists, String(args.list));
          if (!list) return { skipPersist: true, error: `Unknown list "${args.list}". Available: ${listNames(mem.lists)}` };
          set("listId", list.id);
        }
        if (args.priority !== undefined && args.priority !== null) set("priority", PRIORITY_BY_NAME[String(args.priority)]);
        if (args.startDate !== undefined) set("startDate", coerceDate(args.startDate));
        if (args.startTime !== undefined) set("startTime", coerceTime(args.startTime));
        if (args.dueDate !== undefined) set("dueDate", coerceDate(args.dueDate));
        if (args.dueTime !== undefined) set("dueTime", coerceTime(args.dueTime));
        if (args.repeat !== undefined) set("repeat", args.repeat);

        let tags = null;
        if (args.tags !== undefined) tags = normalizeTags(args.tags) ?? [];
        const addTags = normalizeTags(args.addTags) ?? [];
        const removeTags = normalizeTags(args.removeTags) ?? [];
        if (tags !== null || addTags.length || removeTags.length) {
          const lower = (x) => x.toLowerCase();
          let next = tags ?? [...t.tags];
          if (removeTags.length) next = next.filter((x) => !removeTags.map(lower).includes(lower(x)));
          for (const tag of addTags) if (!next.map(lower).includes(lower(tag))) next.push(tag);
          set("tags", next);
        }

        let repeated = null;
        if (args.done !== undefined) {
          const want = Boolean(args.done);
          if (want && t.repeat !== "none" && !t.done) {
            const next = advanceScheduleForRepeat(t.startDate, t.dueDate, t.repeat);
            t.startDate = next.startDate;
            t.dueDate = next.dueDate;
            repeated = next;
            changed.push("schedule");
          } else if (want !== t.done) {
            t.done = want;
            if (want) t.completedAt = now;
            else delete t.completedAt;
            changed.push("done");
          }
        }

        let movedTo = undefined;
        if (args.parentId !== undefined) {
          const target = args.parentId === null || String(args.parentId).trim() === "" ? null : String(args.parentId).trim();
          const currentParent = found.parent ? found.parent.id : null;
          if (target !== currentParent) {
            if (target === t.id) return { skipPersist: true, error: locale === "en" ? "A task cannot be its own subtask" : "任务不能作为自己的子任务" };
            let targetEntry = null;
            if (target) {
              targetEntry = findById(target, mem.tasks);
              if (!targetEntry) return { skipPersist: true, error: `Parent task "${target}" not found` };
              // Refuse moving a task under one of its own descendants.
              const stack = [...t.children];
              while (stack.length) {
                const c = stack.pop();
                if (c.id === target) return { skipPersist: true, error: locale === "en" ? "Cannot move a task under its own subtask" : "不能把任务移动到它自己的子任务下" };
                stack.push(...c.children);
              }
            }
            const idx = found.parentList.indexOf(t);
            if (idx >= 0) found.parentList.splice(idx, 1);
            if (targetEntry) {
              targetEntry.node.children.push(t);
              targetEntry.node.updatedAt = now;
            } else {
              mem.tasks.unshift(t);
            }
            movedTo = target;
            changed.push("parentId");
          }
        }

        if (changed.length === 0) return { skipPersist: true, task: t, changed, parentId: found.parent?.id ?? null };
        t.updatedAt = now;
        return { task: t, changed, parentId: movedTo !== undefined ? movedTo : found.parent?.id ?? null, repeated };
      });

      if (res.error) return errorResult(res.error);
      if (res.unchanged) {
        return jsonResult({ ok: true, changed: [], task: compactTask(res.task, res.payload.lists, null), note: locale === "en" ? "Nothing to change" : "没有需要更新的字段" });
      }
      emitOps(res.rev, [{ op: "update", task: res.task, parentId: res.parentId }]);
      const listName = res.payload.lists.find((l) => l.id === res.task.listId)?.name ?? res.task.listId;
      return jsonResult({
        ok: true,
        changed: res.changed,
        task: { ...compactTask(res.task, res.payload.lists, null), list: listName },
        parentId: res.parentId,
        ...(res.repeated ? { repeated: true, nextStartDate: res.repeated.startDate, nextDueDate: res.repeated.dueDate } : {}),
        rev: res.rev,
      });
    },
  );

  bridge.tools.register(
    {
      name: "task_delete",
      description: T.descs.task_delete,
      inputSchema: {
        type: "object",
        properties: { id: { type: "string", description: "Task id (its subtasks are deleted too)" } },
        required: ["id"],
        additionalProperties: false,
      },
      riskLevel: "write",
      activation: "always",
    },
    async (args) => {
      const id = String(args?.id ?? "").trim();
      if (!id) return errorResult("id is required");
      const res = await store.mutate(async (mem) => {
        const found = findById(id, mem.tasks);
        if (!found) return { skipPersist: true, error: `Task "${id}" not found` };
        const now = Date.now();
        const ids = [];
        const removed = [];
        walkTasks([found.node]).forEach((e) => {
          ids.push(e.node.id);
          removed.push({ id: e.node.id, title: e.node.title });
          mem.tombstones[e.node.id] = now;
        });
        const idx = found.parentList.indexOf(found.node);
        if (idx >= 0) found.parentList.splice(idx, 1);
        if (found.parent) found.parent.updatedAt = now;
        return { deleted: removed, parentId: found.parent?.id ?? null, title: found.node.title };
      });
      if (res.error) return errorResult(res.error);
      emitOps(res.rev, [{ op: "delete", ids: res.deleted.map((d) => d.id) }]);
      return jsonResult({ ok: true, deleted: res.deleted, deletedCount: res.deleted.length, rev: res.rev });
    },
  );
}
