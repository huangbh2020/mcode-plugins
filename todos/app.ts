/// <reference path="../../docs/schemas/plugin-types.d.ts" />

import {
  addDaysYMD,
  advanceScheduleForRepeat,
  base64ToBlob,
  blobToBase64,
  collectAllImageIds,
  collectImageIds,
  countSubtasks,
  DEFAULT_LISTS,
  deleteImageBlob,
  escapeHtml,
  findTaskWithPath,
  flattenTasks,
  formatBytes,
  getCachedImageUrl,
  getImageBlob,
  hasAnySchedule,
  isActiveToday,
  isActiveWithin7Days,
  isDescendantTask,
  isOverdue,
  LIST_COLOR_PALETTE,
  listStoredImageIds,
  loadSnapshot,
  mergeRemotePayloads,
  migrateLegacyV1Tasks,
  normalizeTaskTree,
  processAndStoreImage,
  putImageBlob,
  renderMarkdown,
  resolveImageUrl,
  revokeImageUrl,
  saveSnapshot,
  todayYMD,
  uid,
  type PanelWidths,
  type PriorityNum,
  type RemoteTodosPayload,
  type RepeatRule,
  type SortMode,
  type TodoList,
  type TodoNode,
} from "./db.ts";

/* ── Crisp Inline SVG Icons ── */

const IC = {
  calendar: `<svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/></svg>`,
  trash: `<svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/></svg>`,
  plus: `<svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`,
  expand: `<svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7"/></svg>`,
  doc: `<svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M16 13H8M16 17H8"/></svg>`,
  image: `<svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8.5" r="1.5"/><path d="M21 15l-5-5L5 21"/></svg>`,
  branch: `<svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3v12"/><circle cx="18" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><path d="M18 9a9 9 0 0 1-9 9"/></svg>`,
  repeat: `<svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17 2l4 4-4 4"/><path d="M3 11v-1a4 4 0 0 1 4-4h14"/><path d="M7 22l-4-4 4-4"/><path d="M21 13v1a4 4 0 0 1-4 4H3"/></svg>`,
  upload: `<svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M17 8l-5-5-5 5"/><path d="M12 3v12"/></svg>`,
  back: `<svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>`,
  chevron: `<svg class="ic-sm sel-chevron" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>`,
  caret: `<svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4.5 2.5L8 6l-3.5 3.5"/></svg>`,
  check: `<svg class="opt-check" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>`,
};

function renderProgressRing(done: number, total: number): string {
  const r = 4.8;
  const circ = 2 * Math.PI * r;
  const pct = total > 0 ? done / total : 0;
  const dash = (pct * circ).toFixed(2);
  return `<svg class="ring-prog" viewBox="0 0 14 14"><circle class="ring-bg" cx="7" cy="7" r="${r}"/><circle class="ring-fg" cx="7" cy="7" r="${r}" stroke-dasharray="${dash} ${circ.toFixed(2)}"/></svg>`;
}

/* ── Bilingual Copy (concise & scannable) ── */

const COPY = {
  zh: {
    allProjects: "全部项目",
    unassignedProject: "不限项目",
    smartViews: "视图",
    listsTitle: "清单",
    tagsTitle: "标签",
    today: "今天",
    tomorrow: "明天",
    yesterday: "昨天",
    next7: "最近 7 天",
    inbox: "收集箱",
    scheduled: "已排期",
    all: "全部",
    completed: "已完成",
    moreViews: "更多",
    listView: "列表",
    kanbanView: "看板",
    searchTip: "搜索任务 ( / )",
    viewModeTip: "切换列表 / 看板",
    sortTip: "切换排序（手动 / 时间 / 优先级）",
    sortedManual: "手动排序（支持拖动调整顺序）",
    sortedByDate: "按日期时间排序",
    sortedByPriority: "按优先级排序",
    movedToPrio: (label: string) => `已调整为${label}`,
    searchPlaceholder: "搜索任务、备注或 #标签",
    qaPlaceholder: "添加任务，回车创建…",
    qaAddBtn: "添加",
    dateTime: "日期",
    setDateTime: "设置日期 / 时间段",
    priorityLabels: ["高优先级", "中优先级", "低优先级", "优先级"] as const,
    priorityDetail: ["高优先级", "中优先级", "低优先级", "无优先级"] as const,
    repeatLabels: {
      none: "不重复",
      daily: "每天",
      weekdays: "工作日",
      weekly: "每周",
      monthly: "每月",
    } as Record<RepeatRule, string>,
    groupOverdue: "已逾期",
    groupToday: "今天",
    groupUpcoming: "未来",
    groupNoDate: "无日期",
    groupDone: "已完成",
    emptyTasks: "暂无任务",
    emptyTasksHint: "在上方输入框输入并回车即可创建",
    emptyDetail: "点击任务查看详情",
    emptyDetailHint: "支持长文本、图片附件、时间区间与子任务",
    addSubtask: "添加子任务",
    subtaskPlaceholder: "子任务名称，回车添加",
    detailSubPlaceholder: "添加子任务，回车创建",
    addBtn: "添加",
    cancelBtn: "取消",
    deleteBtn: "删除",
    doneBtn: "完成",
    backBtn: "返回",
    undoBtn: "撤销",
    hierarchy: "层级",
    longTextTitle: "详细描述",
    previewTab: "预览",
    editTab: "编辑",
    fullscreenBtn: "全屏",
    notesPlaceholder: "写下任务详情、代码片段或会议记录（支持 Markdown）…",
    notesEmpty: "暂无描述，点击「编辑」或双击此处输入",
    charsCount: (n: number) => `${n} 字`,
    imagesTitle: (n: number) => `图片 (${n})`,
    uploadImg: "上传",
    pickImg: "选择图片",
    dropHint: "拖拽、点击上传或 Ctrl+V 粘贴图片",
    dropFooterLeft: "支持拖拽或 Ctrl+V 粘贴",
    dropFooterRight: "点击放大",
    subtasksTitle: "子任务",
    addTag: "+ 标签",
    tagPlaceholder: "标签名",
    newListPlaceholder: "清单名称",
    addListTip: "新建清单",
    readerSplit: "双栏",
    readerPreviewOnly: "纯阅读",
    readerEditLabel: "Markdown 编辑",
    readerPreviewLabel: "实时预览",
    lbPrev: "上一张",
    lbNext: "下一张",
    lbClose: "关闭",
    modeSingle: "单日",
    modeRange: "时间区间",
    startLabel: "开始",
    endLabel: "结束",
    unsetDate: "未选择",
    quickToday: "今天",
    quickTomorrow: "明天",
    quick2Days: "今明两天",
    quick3Days: "连续 3 天",
    quickNextWeek: "下周",
    quickClear: "清除",
    timeLabel: "时间",
    startTimeLabel: "开始时间",
    endTimeLabel: "结束时间",
    repeatLabel: "重复",
    confirmOk: "确定",
    confirmDelTitle: "确认删除任务",
    confirmDelDesc: (title: string, subCount: number) =>
      subCount > 0
        ? `将删除「${title}」及其 ${subCount} 个子任务和图片附件，是否继续？`
        : `将删除「${title}」及其内容和附件，是否继续？`,
    confirmDelListTitle: "删除清单",
    confirmDelListDesc: (name: string) => `删除清单「${name}」？其中任务将移入收集箱。`,
    toastCreated: "已添加任务",
    toastSubCreated: "已添加子任务",
    toastDone: "已完成",
    toastRepeated: (nextDate: string) => `已顺延至 ${nextDate}`,
    toastDeleted: "已删除任务",
    toastRestored: "已恢复任务",
    toastImgAdded: (n: number) => (n > 1 ? `已上传 ${n} 张图片` : "已添加图片"),
    toastImgRemoved: "已删除图片",
    toastListCreated: "已创建清单",
    kanbanHigh: "高优先级",
    kanbanMid: "中优先级",
    kanbanLow: "低 / 无优先级",
    weekdays: ["日", "一", "二", "三", "四", "五", "六"],
    monthHeader: (y: number, m: number) => `${y}年 ${m + 1}月`,
    formatMD: (m: number, d: number) => `${m}月${d}日`,
    dblClickEdit: "双击编辑",
  },
  en: {
    allProjects: "All Projects",
    unassignedProject: "No project",
    smartViews: "Views",
    listsTitle: "Lists",
    tagsTitle: "Tags",
    today: "Today",
    tomorrow: "Tomorrow",
    yesterday: "Yesterday",
    next7: "Next 7 Days",
    inbox: "Inbox",
    scheduled: "Scheduled",
    all: "All",
    completed: "Completed",
    moreViews: "More",
    listView: "List",
    kanbanView: "Board",
    searchTip: "Search tasks ( / )",
    viewModeTip: "Toggle List / Board",
    sortTip: "Toggle sort (Manual / Date / Priority)",
    sortedManual: "Manual order (drag to reorder)",
    sortedByDate: "Sorted by date",
    sortedByPriority: "Sorted by priority",
    movedToPrio: (label: string) => `Moved to ${label}`,
    searchPlaceholder: "Search tasks, notes, or #tags",
    qaPlaceholder: "Add a task, press Enter…",
    qaAddBtn: "Add",
    dateTime: "Date",
    setDateTime: "Set date / range",
    priorityLabels: ["High", "Medium", "Low", "Priority"] as const,
    priorityDetail: ["High", "Medium", "Low", "None"] as const,
    repeatLabels: {
      none: "None",
      daily: "Daily",
      weekdays: "Weekdays",
      weekly: "Weekly",
      monthly: "Monthly",
    } as Record<RepeatRule, string>,
    groupOverdue: "Overdue",
    groupToday: "Today",
    groupUpcoming: "Upcoming",
    groupNoDate: "No Date",
    groupDone: "Completed",
    emptyTasks: "No tasks",
    emptyTasksHint: "Type above and press Enter to add one",
    emptyDetail: "Select a task",
    emptyDetailHint: "Supports notes, images, date ranges & subtasks",
    addSubtask: "Add subtask",
    subtaskPlaceholder: "Subtask title, Enter to add",
    detailSubPlaceholder: "Add subtask, Enter to create",
    addBtn: "Add",
    cancelBtn: "Cancel",
    deleteBtn: "Delete",
    doneBtn: "Done",
    backBtn: "Back",
    undoBtn: "Undo",
    hierarchy: "Path",
    longTextTitle: "Notes",
    previewTab: "Preview",
    editTab: "Edit",
    fullscreenBtn: "Expand",
    notesPlaceholder: "Write notes, specs, or code snippets (Markdown)…",
    notesEmpty: "No notes yet. Click Edit or double-click here.",
    charsCount: (n: number) => `${n} chars`,
    imagesTitle: (n: number) => `Images (${n})`,
    uploadImg: "Upload",
    pickImg: "Choose",
    dropHint: "Drop, upload, or Ctrl+V paste images",
    dropFooterLeft: "Drop or Ctrl+V to paste",
    dropFooterRight: "Click to zoom",
    subtasksTitle: "Subtasks",
    addTag: "+ Tag",
    tagPlaceholder: "Tag",
    newListPlaceholder: "List name",
    addListTip: "New list",
    readerSplit: "Split",
    readerPreviewOnly: "Read",
    readerEditLabel: "Markdown",
    readerPreviewLabel: "Preview",
    lbPrev: "Prev",
    lbNext: "Next",
    lbClose: "Close",
    modeSingle: "Single Day",
    modeRange: "Date Range",
    startLabel: "Start",
    endLabel: "End",
    unsetDate: "Not set",
    quickToday: "Today",
    quickTomorrow: "Tomorrow",
    quick2Days: "2 Days",
    quick3Days: "3 Days",
    quickNextWeek: "Next Wk",
    quickClear: "Clear",
    timeLabel: "Time",
    startTimeLabel: "Start Time",
    endTimeLabel: "End Time",
    repeatLabel: "Repeat",
    confirmOk: "OK",
    confirmDelTitle: "Delete Task",
    confirmDelDesc: (title: string, subCount: number) =>
      subCount > 0
        ? `Delete "${title}" along with ${subCount} subtask(s) and images?`
        : `Delete "${title}" and its attachments?`,
    confirmDelListTitle: "Delete List",
    confirmDelListDesc: (name: string) => `Delete "${name}"? Tasks will move to Inbox.`,
    toastCreated: "Task added",
    toastSubCreated: "Subtask added",
    toastDone: "Completed",
    toastRepeated: (nextDate: string) => `Moved to ${nextDate}`,
    toastDeleted: "Task deleted",
    toastRestored: "Task restored",
    toastImgAdded: (n: number) => (n > 1 ? `Added ${n} images` : "Image added"),
    toastImgRemoved: "Image removed",
    toastListCreated: "List created",
    kanbanHigh: "High Priority",
    kanbanMid: "Medium Priority",
    kanbanLow: "Low / None",
    weekdays: ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"],
    monthHeader: (y: number, m: number) => `${y}-${String(m + 1).padStart(2, "0")}`,
    formatMD: (m: number, d: number) => `${m}/${d}`,
    dblClickEdit: "Double-click to edit",
  },
};

type Locale = keyof typeof COPY;

interface ProjectRef {
  id: string;
  name: string;
  path: string;
}

interface ScheduleFields {
  startDate: string;
  startTime: string;
  dueDate: string;
  dueTime: string;
  repeat: RepeatRule;
}

interface DeletedUndoEntry {
  node: TodoNode;
  parentId: string | null;
  index: number;
}

type SyncProvider = "local" | "gas" | "gdrive_oauth";
type SyncPhase = "local" | "idle" | "syncing" | "synced" | "error";

interface SyncConfig {
  syncProvider: SyncProvider;
  syncAuto: boolean;
  syncProxyUrl: string;
  gasEndpointUrl: string;
  gasSecretToken: string;
  gdriveClientId: string;
  gdriveClientSecret: string;
  gdriveRefreshToken: string;
  gdriveAccountEmail: string;
}

interface AppState {
  locale: Locale;
  placement: "sidebar" | "mainTab";
  projects: ProjectRef[];
  filterProjectId: string;
  activeNav: string;
  viewMode: "list" | "kanban";
  sortBy: SortMode;
  searchOpen: boolean;
  search: string;
  doneCollapsed: boolean;
  selectedId: string | null;
  panelWidths: { nav: number; detail: number };
  notesMode: "preview" | "edit";
  expandedIds: Set<string>;
  inlineSubParentId: string | null;
  addingTag: boolean;
  addingList: boolean;
  newListColorIdx: number;
  showCompleted: boolean;
  qa: ScheduleFields & { priority: PriorityNum; listId: string };
  lists: TodoList[];
  tasks: TodoNode[];
  tombstones: Record<string, number>;
  lastSyncedAt: number;
  syncPhase: SyncPhase;
  syncError: string;
  syncCfg: SyncConfig;
}

const PANEL_WIDTH_STORAGE_KEY = "mcode-todos-panel-widths";
const PANEL_WIDTH_KV_KEY = "todos.panelWidths";
const PANEL_BOUNDS = {
  navDefault: 196,
  navMin: 150,
  navMax: 340,
  detailDefault: 396,
  detailMin: 280,
  detailMax: 680,
  listMin: 250,
} as const;

function clampNum(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(v)));
}

function normalizePanelWidths(raw?: PanelWidths | null): { nav: number; detail: number } {
  const nav =
    typeof raw?.nav === "number" && Number.isFinite(raw.nav)
      ? clampNum(raw.nav, PANEL_BOUNDS.navMin, PANEL_BOUNDS.navMax)
      : PANEL_BOUNDS.navDefault;
  const detail =
    typeof raw?.detail === "number" && Number.isFinite(raw.detail)
      ? clampNum(raw.detail, PANEL_BOUNDS.detailMin, PANEL_BOUNDS.detailMax)
      : PANEL_BOUNDS.detailDefault;
  return { nav, detail };
}

function loadCachedPanelWidths(): { nav: number; detail: number } {
  try {
    const raw = window.localStorage.getItem(PANEL_WIDTH_STORAGE_KEY);
    if (raw) return normalizePanelWidths(JSON.parse(raw) as PanelWidths);
  } catch {
    // ignore storage access issues
  }
  return { nav: PANEL_BOUNDS.navDefault, detail: PANEL_BOUNDS.detailDefault };
}

function savePanelWidths(widths: { nav: number; detail: number }): void {
  try {
    window.localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, JSON.stringify(widths));
  } catch {
    // ignore
  }
  try {
    void window.mcode.storage.set(PANEL_WIDTH_KV_KEY, widths);
  } catch {
    // ignore
  }
}

const state: AppState = {
  locale: "zh",
  placement: "sidebar",
  projects: [],
  filterProjectId: "__all__",
  activeNav: "all",
  viewMode: "list",
  sortBy: "date",
  searchOpen: false,
  search: "",
  doneCollapsed: false,
  selectedId: null,
  panelWidths: loadCachedPanelWidths(),
  notesMode: "preview",
  expandedIds: new Set<string>(),
  inlineSubParentId: null,
  addingTag: false,
  addingList: false,
  newListColorIdx: 2,
  showCompleted: true,
  qa: {
    startDate: "",
    startTime: "",
    dueDate: "",
    dueTime: "",
    repeat: "none",
    priority: 1,
    listId: "inbox",
  },
  lists: DEFAULT_LISTS.map((l) => ({ ...l })),
  tasks: [],
  tombstones: {},
  lastSyncedAt: 0,
  syncPhase: "local",
  syncError: "",
  syncCfg: {
    syncProvider: "local",
    syncAuto: true,
    syncProxyUrl: "",
    gasEndpointUrl: "",
    gasSecretToken: "",
    gdriveClientId: "",
    gdriveClientSecret: "",
    gdriveRefreshToken: "",
    gdriveAccountEmail: "",
  },
};

function L() {
  return COPY[state.locale];
}

function formatDayShort(dateStr: string): string {
  if (!dateStr) return "";
  const today = todayYMD();
  const tomorrow = addDaysYMD(today, 1);
  const yesterday = addDaysYMD(today, -1);
  if (dateStr === today) return L().today;
  if (dateStr === tomorrow) return L().tomorrow;
  if (dateStr === yesterday) return L().yesterday;
  const [, m, d] = dateStr.split("-");
  return L().formatMD(Number(m), Number(d));
}

function formatScheduleLabel(s: Pick<ScheduleFields, "startDate" | "startTime" | "dueDate" | "dueTime">): string {
  const { startDate, startTime, dueDate, dueTime } = s;
  if (!startDate && !dueDate) return "";

  // Range with both start & end
  if (startDate && dueDate) {
    if (startDate === dueDate) {
      const d = formatDayShort(startDate);
      if (startTime && dueTime) return `${d} ${startTime}~${dueTime}`;
      if (startTime || dueTime) return `${d} ${startTime || dueTime}`;
      return d;
    }
    const left = startTime ? `${formatDayShort(startDate)} ${startTime}` : formatDayShort(startDate);
    const right = dueTime ? `${formatDayShort(dueDate)} ${dueTime}` : formatDayShort(dueDate);
    return `${left} ~ ${right}`;
  }

  // Only dueDate or only startDate
  const d = formatDayShort(dueDate || startDate);
  const t = dueDate ? dueTime : startTime;
  return t ? `${d} ${t}` : d;
}

/* ── Persistence ── */

let saveTimer: number | null = null;
function schedulePersist(): void {
  if (saveTimer !== null) window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    saveTimer = null;
    void saveSnapshot({
      tasks: state.tasks,
      lists: state.lists,
      sortBy: state.sortBy,
      panelWidths: state.panelWidths,
      tombstones: state.tombstones,
      lastSyncedAt: state.lastSyncedAt,
    });
  }, 180);
  scheduleAutoSync();
}

async function persistNow(triggerSync = true): Promise<void> {
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
  }
  await saveSnapshot({
    tasks: state.tasks,
    lists: state.lists,
    sortBy: state.sortBy,
    panelWidths: state.panelWidths,
    tombstones: state.tombstones,
    lastSyncedAt: state.lastSyncedAt,
  });
  if (triggerSync) scheduleAutoSync();
}

/* ── Toast (with optional Undo) & Confirm Dialog ── */

let toastTimer: number | null = null;
let lastUndo: DeletedUndoEntry | null = null;

function showToast(msg: string, undoEntry?: DeletedUndoEntry): void {
  const el = document.getElementById("toast");
  if (!el) return;
  lastUndo = undoEntry ?? null;
  if (undoEntry) {
    el.innerHTML = `<span>${escapeHtml(msg)}</span><button class="toast-undo-btn" id="toastUndoBtn">${escapeHtml(L().undoBtn)}</button>`;
  } else {
    el.textContent = msg;
  }
  el.classList.add("show");
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    el.classList.remove("show");
    lastUndo = null;
  }, undoEntry ? 5000 : 2000);
}

let pendingConfirmAction: (() => void) | null = null;
function openConfirm(title: string, desc: string, onOk: () => void): void {
  const titleEl = document.getElementById("confirmTitle");
  const descEl = document.getElementById("confirmDesc");
  const cancelBtn = document.getElementById("confirmCancelBtn");
  const okBtn = document.getElementById("confirmOkBtn");
  const mask = document.getElementById("confirmMask");
  if (!titleEl || !descEl || !cancelBtn || !okBtn || !mask) return;
  titleEl.textContent = title;
  descEl.textContent = desc;
  cancelBtn.textContent = L().cancelBtn;
  okBtn.textContent = L().deleteBtn;
  pendingConfirmAction = onOk;
  mask.classList.add("open");
}

function closeConfirm(): void {
  pendingConfirmAction = null;
  document.getElementById("confirmMask")?.classList.remove("open");
}

/* ── Custom Mcode-style Select Menu (replaces all native <select>) ── */

interface SelectMenuOption {
  value: string;
  label: string;
  dotColor?: string;
}

let activeSelectAnchor: HTMLElement | null = null;
let activeSelectHandler: ((value: string) => void) | null = null;

function openSelectMenu(
  anchor: HTMLElement,
  options: SelectMenuOption[],
  currentValue: string,
  onSelect: (value: string) => void,
): void {
  const pop = document.getElementById("selectPopover");
  const backdrop = document.getElementById("selectBackdrop");
  if (!pop || !backdrop) return;

  if (activeSelectAnchor === anchor && pop.classList.contains("open")) {
    closeSelectMenu();
    return;
  }

  closeSelectMenu();
  activeSelectAnchor = anchor;
  activeSelectHandler = onSelect;
  anchor.classList.add("open");

  pop.innerHTML = options
    .map(
      (opt) => `
      <button class="select-option ${opt.value === currentValue ? "selected" : ""}" data-select-opt="${escapeHtml(opt.value)}">
        ${opt.dotColor ? `<span class="list-dot" style="background:${escapeHtml(opt.dotColor)}"></span>` : ""}
        <span class="opt-label">${escapeHtml(opt.label)}</span>
        ${IC.check}
      </button>`,
    )
    .join("");

  const rect = anchor.getBoundingClientRect();
  pop.style.minWidth = `${Math.max(148, Math.round(rect.width))}px`;
  pop.classList.add("open");
  backdrop.classList.add("open");

  const popRect = pop.getBoundingClientRect();
  const left = Math.min(window.innerWidth - popRect.width - 8, Math.max(8, rect.left));
  const spaceBelow = window.innerHeight - rect.bottom - 8;
  const top =
    spaceBelow >= popRect.height || spaceBelow >= rect.top
      ? Math.min(window.innerHeight - popRect.height - 8, rect.bottom + 5)
      : Math.max(8, rect.top - popRect.height - 5);

  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  syncQuickAddExpanded();
}

function closeSelectMenu(): void {
  activeSelectAnchor?.classList.remove("open");
  activeSelectAnchor = null;
  activeSelectHandler = null;
  document.getElementById("selectPopover")?.classList.remove("open");
  document.getElementById("selectBackdrop")?.classList.remove("open");
  syncQuickAddExpanded();
}

function listDisplayName(l: TodoList): string {
  return l.id === "inbox" ? L().inbox : l.name;
}

const PRIORITY_DOTS = ["var(--p0)", "var(--p1)", "var(--p2)", "var(--p3)"] as const;

/* ── Responsive Layout & Theme ── */

function applyTheme(scheme: "light" | "dark"): void {
  document.documentElement.dataset.theme = scheme;
}

function getEffectivePanelWidths(): { nav: number; detail: number } {
  const shell = document.getElementById("appShell");
  const shellW = shell?.clientWidth || window.innerWidth;
  let nav = state.panelWidths.nav;
  let detail = state.panelWidths.detail;
  if (shellW <= 0) return { nav, detail };
  const layout = document.documentElement.dataset.layout;

  if (layout === "wide") {
    const maxNav = Math.max(
      PANEL_BOUNDS.navMin,
      Math.min(PANEL_BOUNDS.navMax, shellW - PANEL_BOUNDS.listMin - PANEL_BOUNDS.detailMin),
    );
    nav = clampNum(nav, PANEL_BOUNDS.navMin, maxNav);
    const maxDetail = Math.max(
      PANEL_BOUNDS.detailMin,
      Math.min(PANEL_BOUNDS.detailMax, shellW - nav - PANEL_BOUNDS.listMin),
    );
    detail = clampNum(detail, PANEL_BOUNDS.detailMin, maxDetail);
  } else if (layout === "medium") {
    const maxDetail = Math.max(
      PANEL_BOUNDS.detailMin,
      Math.min(PANEL_BOUNDS.detailMax, shellW - PANEL_BOUNDS.listMin),
    );
    detail = clampNum(detail, PANEL_BOUNDS.detailMin, maxDetail);
  }

  return { nav, detail };
}

function applyPanelWidths(): void {
  const shell = document.getElementById("appShell");
  if (!shell) return;
  const { nav, detail } = getEffectivePanelWidths();
  shell.style.setProperty("--nav-width", `${nav}px`);
  shell.style.setProperty("--detail-width", `${detail}px`);
}

function updateResponsiveLayout(): void {
  const w = window.innerWidth;
  const effective = w >= 1040 ? "wide" : w >= 700 ? "medium" : "sidebar";
  if (document.documentElement.dataset.layout !== effective) {
    document.documentElement.dataset.layout = effective;
    if (effective !== "sidebar") {
      document.getElementById("detailCol")?.classList.remove("mobile-open");
    }
    renderTaskList();
  }
  applyPanelWidths();
  fitSidebarFilterStrip();
}

/* ── Filtering & Sorting ── */

function matchesSearch(task: TodoNode, q: string): boolean {
  if (!q) return true;
  const low = q.toLowerCase();
  if (task.title.toLowerCase().includes(low)) return true;
  if (task.notes.toLowerCase().includes(low)) return true;
  if (task.tags.some((tg) => (`#${tg}`).toLowerCase().includes(low))) return true;
  return task.children.some((c) => matchesSearch(c, q));
}

function getProjectScopedTasks(): TodoNode[] {
  if (state.filterProjectId === "__all__") return state.tasks;
  return state.tasks.filter((t) => t.projectId === state.filterProjectId);
}

function sortKeyDate(t: TodoNode): string {
  const d = t.startDate || t.dueDate;
  if (!d) return "9999-99-99 99:99";
  const tm = t.startDate ? (t.startTime || "99:99") : (t.dueTime || "99:99");
  return `${d} ${tm}`;
}

function getFilteredTopTasks(): TodoNode[] {
  const today = todayYMD();
  const nav = state.activeNav;
  const q = state.search.trim();

  return getProjectScopedTasks()
    .filter((t) => {
      if (!matchesSearch(t, q)) return false;
      if (nav === "completed") return t.done;
      if (!state.showCompleted && t.done && nav !== "all") return false;
      if (nav === "all") return state.showCompleted ? true : !t.done;
      if (nav === "inbox") return !t.done && t.listId === "inbox";
      if (nav === "today") return !t.done && (isActiveToday(t, today) || isOverdue(t, today));
      if (nav === "next7") return !t.done && (isActiveWithin7Days(t, today) || isOverdue(t, today));
      if (nav === "scheduled") return !t.done && hasAnySchedule(t);
      if (nav.startsWith("list:")) return t.listId === nav.slice(5);
      if (nav.startsWith("tag:")) return t.tags.includes(nav.slice(4));
      return true;
    })
    .sort((a, b) => {
      if (a.done !== b.done) return a.done ? 1 : -1;
      if (state.sortBy === "manual") return 0; // preserve array order
      if (state.sortBy === "priority") {
        if (a.priority !== b.priority) return a.priority - b.priority;
        return b.createdAt - a.createdAt;
      }
      const da = sortKeyDate(a);
      const db = sortKeyDate(b);
      if (da !== db) return da.localeCompare(db);
      if (a.priority !== b.priority) return a.priority - b.priority;
      return b.createdAt - a.createdAt;
    });
}

/* ── Lazy Image Hydration ── */

function hydrateVisibleImages(): void {
  const imgs = document.querySelectorAll<HTMLImageElement>("img[data-blob-id]");
  imgs.forEach((img) => {
    const id = img.dataset.blobId;
    if (!id) return;
    const cached = getCachedImageUrl(id);
    if (cached) {
      if (img.src !== cached) img.src = cached;
      return;
    }
    void resolveImageUrl(id).then((url) => {
      if (url && img.isConnected && img.dataset.blobId === id) {
        img.src = url;
      }
    });
  });
}

/* ── Static Labels ── */

function applyStaticLabels(): void {
  const c = L();
  const setText = (id: string, txt: string) => {
    const el = document.getElementById(id);
    if (el) el.textContent = txt;
  };
  setText("qaSubmitBtn", c.qaAddBtn);
  setText("rmSplitBtn", c.readerSplit);
  setText("rmPreviewBtn", c.readerPreviewOnly);
  setText("readerCloseBtn", c.doneBtn);
  setText("readerEditLabel", c.readerEditLabel);
  setText("readerPreviewLabel", c.readerPreviewLabel);
  setText("lbPrev", c.lbPrev);
  setText("lbNext", c.lbNext);
  setText("lbClose", c.lbClose);

  const toggleSearchBtn = document.getElementById("toggleSearchBtn");
  if (toggleSearchBtn) {
    toggleSearchBtn.title = c.searchTip;
    toggleSearchBtn.classList.toggle("active", state.searchOpen);
  }
  const toggleViewModeBtn = document.getElementById("toggleViewModeBtn");
  if (toggleViewModeBtn) {
    toggleViewModeBtn.title = c.viewModeTip;
    toggleViewModeBtn.classList.toggle("active", state.viewMode === "kanban");
  }
  const sortBtn = document.getElementById("sortBtn");
  if (sortBtn) sortBtn.title = c.sortTip;
  const searchInput = document.getElementById("searchInput") as HTMLInputElement | null;
  if (searchInput) searchInput.placeholder = c.searchPlaceholder;
  const qaTitle = document.getElementById("qaTitle") as HTMLInputElement | null;
  if (qaTitle) qaTitle.placeholder = c.qaPlaceholder;
  const readerTa = document.getElementById("readerTextarea") as HTMLTextAreaElement | null;
  if (readerTa) readerTa.placeholder = c.notesPlaceholder;
}

/* ── Column 1: Left Nav & Responsive Filter Strip ── */

let stripOverflowOptions: SelectMenuOption[] = [];
let stripPrimaryItems: Array<{ id: string; label: string; count: number }> = [];
let stripExtraItems: SelectMenuOption[] = [];
let viewSwitcherOptions: SelectMenuOption[] = [];

function fitSidebarFilterStrip(): void {
  const strip = document.getElementById("sidebarFilterStrip");
  if (!strip) return;
  const layout = document.documentElement.dataset.layout;
  if (layout !== "sidebar" && layout !== "medium") return;

  const availWidth = strip.clientWidth;
  if (availWidth <= 0) return;

  const cs = getComputedStyle(strip);
  const padX = (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  const gap = parseFloat(cs.columnGap || cs.gap) || 6;
  const maxContentW = availWidth - padX;

  const chips = Array.from(strip.querySelectorAll<HTMLElement>("[data-strip-chip]"));
  const moreBtn = document.getElementById("filterStripMoreBtn");
  if (!moreBtn || chips.length === 0) return;

  // Reset visibility to measure natural widths
  for (const ch of chips) ch.style.display = "";
  moreBtn.style.display = "none";

  const chipWidths = chips.map((ch) => Math.ceil(ch.getBoundingClientRect().width));
  const totalChipsWidth =
    chipWidths.reduce((sum, w) => sum + w, 0) + gap * Math.max(0, chips.length - 1);

  const activeInPrimary = stripPrimaryItems.some((it) => it.id === state.activeNav);
  const activeOutsidePrimary = !activeInPrimary;

  // If all primary chips fit and current view isn't in extra/overflow, no "More" needed
  if (totalChipsWidth <= maxContentW && !activeOutsidePrimary && stripExtraItems.length === 0) {
    stripOverflowOptions = [];
    return;
  }

  const activeOption =
    stripPrimaryItems.find((it) => it.id === state.activeNav) ??
    stripExtraItems.find((it) => it.value === state.activeNav);

  const setMoreLabel = (label: string, isActive: boolean) => {
    moreBtn.classList.toggle("active", isActive);
    moreBtn.innerHTML = `<span>${escapeHtml(label)}</span>${IC.chevron}`;
  };

  setMoreLabel(L().moreViews, false);
  moreBtn.style.display = "inline-flex";
  const moreDefaultW = Math.ceil(moreBtn.getBoundingClientRect().width);

  // If all primary chips fit cleanly alongside the More button
  if (totalChipsWidth <= maxContentW && totalChipsWidth + gap + moreDefaultW <= maxContentW) {
    if (activeOutsidePrimary && activeOption) {
      const lbl = "label" in activeOption ? activeOption.label : "";
      setMoreLabel(lbl || L().moreViews, true);
    }
    stripOverflowOptions = [...stripExtraItems];
    return;
  }

  // Fit as many leading chips as possible alongside the More button
  let usedW = 0;
  let visibleCount = 0;
  for (let i = 0; i < chips.length; i++) {
    const nextW = usedW + (i > 0 ? gap : 0) + chipWidths[i];
    const neededWithMore = nextW + gap + moreDefaultW;
    if (neededWithMore <= maxContentW || i === 0) {
      usedW = nextW;
      visibleCount = i + 1;
    } else {
      break;
    }
  }

  const hiddenPrimary: SelectMenuOption[] = [];
  let hiddenActiveLabel: string | null = null;
  for (let i = 0; i < chips.length; i++) {
    const item = stripPrimaryItems[i];
    if (i >= visibleCount && item) {
      chips[i].style.display = "none";
      hiddenPrimary.push({
        value: item.id,
        label: item.count > 0 ? `${item.label} ${item.count}` : item.label,
      });
      if (item.id === state.activeNav) hiddenActiveLabel = item.label;
    }
  }

  if (hiddenActiveLabel) {
    setMoreLabel(hiddenActiveLabel, true);
  } else if (activeOutsidePrimary && activeOption) {
    const lbl = "label" in activeOption ? activeOption.label : "";
    setMoreLabel(lbl || L().moreViews, true);
  } else {
    setMoreLabel(L().moreViews, false);
  }

  // Re-check width after potentially longer active label on More button
  while (visibleCount > 1 && usedW + gap + Math.ceil(moreBtn.getBoundingClientRect().width) > maxContentW) {
    visibleCount--;
    chips[visibleCount].style.display = "none";
    usedW -= chipWidths[visibleCount] + gap;
    const item = stripPrimaryItems[visibleCount];
    if (item) {
      hiddenPrimary.unshift({
        value: item.id,
        label: item.count > 0 ? `${item.label} ${item.count}` : item.label,
      });
      if (item.id === state.activeNav) {
        setMoreLabel(item.label, true);
      }
    }
  }

  stripOverflowOptions = [...hiddenPrimary, ...stripExtraItems];
  if (stripOverflowOptions.length === 0) {
    moreBtn.style.display = "none";
  }
}

function renderNav(): void {
  const c = L();
  const today = todayYMD();
  const scoped = getProjectScopedTasks();
  const openTasks = scoped.filter((t) => !t.done);

  const counts = {
    today: openTasks.filter((t) => isActiveToday(t, today) || isOverdue(t, today)).length,
    next7: openTasks.filter((t) => isActiveWithin7Days(t, today) || isOverdue(t, today)).length,
    inbox: openTasks.filter((t) => t.listId === "inbox").length,
    scheduled: openTasks.filter((t) => hasAnySchedule(t)).length,
    all: openTasks.length,
    completed: scoped.filter((t) => t.done).length,
  };

  const smartItems = [
    { id: "today", dot: "#38bdf8", label: c.today, count: counts.today },
    { id: "next7", dot: "#a78bfa", label: c.next7, count: counts.next7 },
    { id: "inbox", dot: "#10b981", label: c.inbox, count: counts.inbox },
    { id: "scheduled", dot: "#fbbf24", label: c.scheduled, count: counts.scheduled },
    { id: "all", dot: "#9ca3b2", label: c.all, count: counts.all },
    { id: "completed", dot: "#10b981", label: c.completed, count: counts.completed },
  ];

  const allTags = Array.from(new Set(flattenTasks(scoped).flatMap((t) => t.tags)));

  const currentProjectLabel =
    state.filterProjectId === "__all__"
      ? c.allProjects
      : (state.projects.find((p) => p.id === state.filterProjectId)?.name ?? c.allProjects);

  const customLists = state.lists.filter((l) => l.id !== "inbox");
  const navCol = document.getElementById("navCol");
  if (navCol) {
    navCol.innerHTML = `
      ${
        state.projects.length > 0
          ? `<div class="project-select-wrap">
              <button class="project-select-btn" id="projectScopeBtn">
                <span class="sel-text">${escapeHtml(currentProjectLabel)}</span>
                ${IC.chevron}
              </button>
            </div>`
          : ""
      }

      <div>
        <div class="nav-section-title"><span>${escapeHtml(c.smartViews)}</span></div>
        <div class="nav-list">
          ${smartItems
            .map(
              (item) => `
            <button class="nav-item ${state.activeNav === item.id ? "active" : ""}" data-nav="${item.id}">
              <span class="list-dot" style="background:${item.dot}"></span>
              <span class="label">${escapeHtml(item.label)}</span>
              ${item.count > 0 ? `<span class="count">${item.count}</span>` : ""}
            </button>`,
            )
            .join("")}
        </div>
      </div>

      <div>
        <div class="nav-section-title">
          <span>${escapeHtml(c.listsTitle)}</span>
          <button class="icon-btn" style="width:22px;height:22px" id="openNewListBtn" title="${escapeHtml(c.addListTip)}">${IC.plus}</button>
        </div>
        <div class="nav-list">
          ${customLists
            .map((l) => {
              const cnt = openTasks.filter((t) => t.listId === l.id).length;
              const key = `list:${l.id}`;
              return `
                <button class="nav-item ${state.activeNav === key ? "active" : ""}" data-nav="${escapeHtml(key)}">
                  <span class="list-dot" style="background:${escapeHtml(l.color)}"></span>
                  <span class="label">${escapeHtml(l.name)}</span>
                  ${cnt > 0 ? `<span class="count">${cnt}</span>` : ""}
                  <span class="nav-del-btn" data-del-list="${escapeHtml(l.id)}" title="${escapeHtml(c.deleteBtn)}">✕</span>
                </button>`;
            })
            .join("")}
        </div>
        ${
          state.addingList
            ? `<div class="inline-list-form">
                <button class="color-dot-btn" id="cycleListColorBtn" style="background:${LIST_COLOR_PALETTE[state.newListColorIdx]}"></button>
                <input id="newListNameInput" type="text" placeholder="${escapeHtml(c.newListPlaceholder)}" />
              </div>`
            : ""
        }
      </div>

      ${
        allTags.length > 0
          ? `<div>
              <div class="nav-section-title"><span>${escapeHtml(c.tagsTitle)}</span></div>
              <div class="tag-cloud">
                ${allTags
                  .map((tg) => {
                    const key = `tag:${tg}`;
                    return `<button class="tag-pill-nav ${state.activeNav === key ? "active" : ""}" data-nav="${escapeHtml(key)}">#${escapeHtml(tg)}</button>`;
                  })
                  .join("")}
              </div>
            </div>`
          : ""
      }
    `;
  }

  // Sidebar compact underline tabs (auto-collapses overflowing tabs into "More")
  const strip = document.getElementById("sidebarFilterStrip");
  if (strip) {
    stripPrimaryItems = [
      { id: "today", label: c.today, count: counts.today },
      { id: "all", label: c.all, count: counts.all },
      { id: "inbox", label: c.inbox, count: counts.inbox },
      { id: "next7", label: c.next7, count: counts.next7 },
    ];
    stripExtraItems = [
      { value: "scheduled", label: `${c.scheduled}${counts.scheduled ? ` ${counts.scheduled}` : ""}`, dotColor: "#fbbf24" },
      { value: "completed", label: `${c.completed}${counts.completed ? ` ${counts.completed}` : ""}`, dotColor: "#10b981" },
      ...customLists.map((l) => {
        const cnt = openTasks.filter((t) => t.listId === l.id).length;
        return {
          value: `list:${l.id}`,
          label: `${l.name}${cnt ? ` ${cnt}` : ""}`,
          dotColor: l.color,
        };
      }),
      ...allTags.map((tg) => ({ value: `tag:${tg}`, label: `#${tg}` })),
    ];

    strip.innerHTML =
      stripPrimaryItems
        .map(
          (s) =>
            `<button class="chip ${state.activeNav === s.id ? "active" : ""}" data-strip-chip="${s.id}" data-nav="${s.id}"><span>${escapeHtml(s.label)}</span>${s.count > 0 ? `<span class="chip-num">${s.count}</span>` : ""}</button>`,
        )
        .join("") +
      `<button class="chip chip-more" id="filterStripMoreBtn" style="display:none"></button>`;

    fitSidebarFilterStrip();
  }

  // Full view switcher options for header title trigger (in sidebar / medium)
  viewSwitcherOptions = [
    ...smartItems.map((s) => ({
      value: s.id,
      label: s.count > 0 ? `${s.label} ${s.count}` : s.label,
      dotColor: s.dot,
    })),
    ...customLists.map((l) => {
      const cnt = openTasks.filter((t) => t.listId === l.id).length;
      return {
        value: `list:${l.id}`,
        label: cnt > 0 ? `${l.name} ${cnt}` : l.name,
        dotColor: l.color,
      };
    }),
    ...allTags.map((tg) => ({ value: `tag:${tg}`, label: `#${tg}` })),
  ];

  // Header Title & Count Pill
  const titleMap: Record<string, string> = {
    today: c.today,
    next7: c.next7,
    inbox: c.inbox,
    scheduled: c.scheduled,
    all: c.all,
    completed: c.completed,
  };
  let title = titleMap[state.activeNav];
  if (!title && state.activeNav.startsWith("list:")) {
    title = state.lists.find((l) => l.id === state.activeNav.slice(5))?.name ?? c.listsTitle;
  } else if (!title && state.activeNav.startsWith("tag:")) {
    title = `#${state.activeNav.slice(4)}`;
  }
  const viewTitleEl = document.getElementById("viewTitle");
  if (viewTitleEl) viewTitleEl.textContent = title || c.all;

  const viewCountEl = document.getElementById("viewCountPill");
  if (viewCountEl) {
    const visible = getFilteredTopTasks();
    const n = state.activeNav === "completed" ? visible.length : visible.filter((t) => !t.done).length;
    viewCountEl.textContent = n > 0 ? String(n) : "";
  }

  const subEl = document.getElementById("viewSubtitle");
  if (subEl) {
    const proj =
      state.filterProjectId === "__all__"
        ? ""
        : (state.projects.find((p) => p.id === state.filterProjectId)?.name ?? "");
    subEl.textContent = proj;
  }

  // Quick-add list selector button
  const qaListBtn = document.getElementById("qaListBtn");
  if (qaListBtn) {
    const curList = state.lists.find((l) => l.id === state.qa.listId) ?? state.lists[0];
    if (curList) {
      qaListBtn.innerHTML = `<span class="list-dot" style="background:${escapeHtml(curList.color)}"></span><span class="sel-text">${escapeHtml(listDisplayName(curList))}</span>${IC.chevron}`;
    }
  }
}

/* ── Column 2: Clean Recursive Task Tree & Kanban ── */

function renderTaskNode(task: TodoNode, depth: number, today: string, reserveCaret = true): string {
  const c = L();
  const hasKids = task.children.length > 0;
  const isAddingHere = state.inlineSubParentId === task.id;
  const isExpanded = state.expandedIds.has(task.id) || isAddingHere;
  const isSelected = state.selectedId === task.id;
  const subStat = countSubtasks(task);
  const overdue = isOverdue(task, today);
  const isToday = isActiveToday(task, today) && !task.done;
  const dateText = formatScheduleLabel(task);
  const hasNotes = task.notes.trim().length > 0;
  const imgCount = task.images.length;
  const hasTags = task.tags.length > 0;
  const isRangeDate = dateText.includes("~");

  // Keep simple tasks on one compact line; use a compact second line only for multi-part metadata
  const useSecondLineMeta = subStat.total > 0 || hasTags || isRangeDate;

  const inlineMetaHtml =
    !useSecondLineMeta && (dateText || hasNotes || imgCount > 0)
      ? `<div class="task-inline-meta">
          ${hasNotes ? `<span class="inline-meta-ic" title="${escapeHtml(c.longTextTitle)}">${IC.doc}</span>` : ""}
          ${
            imgCount > 0
              ? `<span class="inline-meta-ic">${IC.image}<span>${imgCount}</span></span>`
              : ""
          }
          ${
            dateText
              ? `<span class="inline-date-badge ${task.done ? "muted" : overdue ? "overdue" : isToday ? "today" : ""}">
                  <span>${escapeHtml(dateText)}</span>
                  ${task.repeat !== "none" ? IC.repeat : ""}
                </span>`
              : ""
          }
        </div>`
      : "";

  const kidsHaveKids = task.children.some(
    (kid) => kid.children.length > 0 || state.inlineSubParentId === kid.id,
  );

  const childrenHtml =
    (hasKids || isAddingHere) && isExpanded
      ? `<div class="task-children">
          ${task.children.map((kid) => renderTaskNode(kid, depth + 1, today, kidsHaveKids)).join("")}
          ${
            isAddingHere
              ? `<div class="inline-sub-composer">
                  <input id="inlineSubInput" data-parent-id="${escapeHtml(task.id)}" type="text" placeholder="${escapeHtml(c.subtaskPlaceholder)}" />
                  <button class="btn-primary-sm" data-commit-inline-sub="${escapeHtml(task.id)}">${escapeHtml(c.addBtn)}</button>
                </div>`
              : `<button class="inline-add-sub" data-open-inline-sub="${escapeHtml(task.id)}">${IC.plus}<span>${escapeHtml(c.addSubtask)}</span></button>`
          }
        </div>`
      : "";

  const caretHtml =
    hasKids || reserveCaret
      ? `<button class="expand-caret ${hasKids ? "" : "placeholder"} ${isExpanded ? "open" : ""}" data-toggle-expand="${escapeHtml(task.id)}">
          <svg width="10" height="10" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4.5 2.5L8 6l-3.5 3.5"/></svg>
        </button>`
      : "";

  return `
    <div class="task-node" data-node="${escapeHtml(task.id)}">
      <div class="task-row ${isSelected ? "selected" : ""} ${task.done ? "done" : ""}" draggable="true" data-drag-task="${escapeHtml(task.id)}" data-select="${escapeHtml(task.id)}">
        ${caretHtml}

        <button class="check-circle ${task.done ? "checked" : ""}" data-p="${task.priority}" data-toggle-done="${escapeHtml(task.id)}">
          <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.3L5 8.8l4.5-5.3"/></svg>
        </button>

        <div class="task-row-main">
          <div class="task-row-top">
            <div class="task-row-title">${escapeHtml(task.title)}</div>
            ${inlineMetaHtml}
            <div class="row-quick-hover">
              <button class="icon-btn" data-open-inline-sub="${escapeHtml(task.id)}" title="${escapeHtml(c.addSubtask)}">${IC.plus}</button>
              <button class="icon-btn danger" data-del-task="${escapeHtml(task.id)}" title="${escapeHtml(c.deleteBtn)}">${IC.trash}</button>
            </div>
          </div>
          ${
            useSecondLineMeta
              ? `<div class="task-row-meta">
                  ${
                    dateText
                      ? `<span class="meta-inline ${task.done ? "" : overdue ? "overdue" : isToday ? "today" : ""}">
                          ${IC.calendar}
                          <span>${escapeHtml(dateText)}</span>
                          ${task.repeat !== "none" ? IC.repeat : ""}
                        </span>`
                      : ""
                  }
                  ${
                    subStat.total > 0
                      ? `<span class="meta-inline ${subStat.done === subStat.total ? "sub-done" : ""}">
                          ${renderProgressRing(subStat.done, subStat.total)}
                          <span>${subStat.done}/${subStat.total}</span>
                        </span>`
                      : ""
                  }
                  ${hasNotes ? `<span class="meta-inline" title="${escapeHtml(c.longTextTitle)}">${IC.doc}</span>` : ""}
                  ${
                    imgCount > 0
                      ? `<span class="meta-inline">
                          ${IC.image}
                          <span>${imgCount}</span>
                        </span>`
                      : ""
                  }
                  ${task.tags
                    .slice(0, 2)
                    .map((tg) => `<span class="tag-dot">#${escapeHtml(tg)}</span>`)
                    .join("")}
                </div>`
              : ""
          }
        </div>
      </div>
      ${childrenHtml}
    </div>
  `;
}

function renderTaskList(): void {
  const c = L();
  const container = document.getElementById("taskScroll");
  if (!container) return;
  const items = getFilteredTopTasks();
  const today = todayYMD();

  const viewCountEl = document.getElementById("viewCountPill");
  if (viewCountEl) {
    const n = state.activeNav === "completed" ? items.length : items.filter((t) => !t.done).length;
    viewCountEl.textContent = n > 0 ? String(n) : "";
  }

  if (items.length === 0) {
    container.innerHTML = `<div class="empty-state">${escapeHtml(c.emptyTasks)}<br/><span>${escapeHtml(c.emptyTasksHint)}</span></div>`;
    return;
  }

  if (state.viewMode === "kanban" && document.documentElement.dataset.layout !== "sidebar") {
    const cols: Array<{ prio: PriorityNum; dot: string; title: string; items: TodoNode[] }> = [
      { prio: 0, dot: "var(--p0)", title: c.kanbanHigh, items: items.filter((t) => !t.done && t.priority === 0) },
      { prio: 1, dot: "var(--p1)", title: c.kanbanMid, items: items.filter((t) => !t.done && t.priority === 1) },
      { prio: 2, dot: "var(--p2)", title: c.kanbanLow, items: items.filter((t) => !t.done && t.priority >= 2) },
    ];
    container.innerHTML = `<div class="kanban-board">
      ${cols
        .map(
          (col) => `
        <div class="kanban-col" data-kanban-col-prio="${col.prio}">
          <div class="kanban-col-title">
            <span class="kanban-head-l"><span class="list-dot" style="background:${col.dot}"></span><span>${escapeHtml(col.title)}</span></span>
            <span>${col.items.length}</span>
          </div>
          ${
            col.items.length > 0
              ? col.items
                  .map((t) => {
                    const sub = countSubtasks(t);
                    const sched = formatScheduleLabel(t);
                    return `
                  <div class="kanban-card ${state.selectedId === t.id ? "selected" : ""}" draggable="true" data-drag-task="${escapeHtml(t.id)}" data-select="${escapeHtml(t.id)}">
                    <div class="kanban-card-title">${escapeHtml(t.title)}</div>
                    <div class="task-row-meta">
                      ${sched ? `<span class="meta-inline ${isOverdue(t, today) ? "overdue" : isActiveToday(t, today) ? "today" : ""}">${IC.calendar}<span>${escapeHtml(sched)}</span></span>` : ""}
                      ${sub.total ? `<span class="meta-inline ${sub.done === sub.total ? "sub-done" : ""}">${renderProgressRing(sub.done, sub.total)}<span>${sub.done}/${sub.total}</span></span>` : ""}
                      ${t.images.length ? `<span class="meta-inline">${IC.image}<span>${t.images.length}</span></span>` : ""}
                      ${t.tags.slice(0, 2).map((tg) => `<span class="tag-dot">#${escapeHtml(tg)}</span>`).join("")}
                    </div>
                  </div>`;
                  })
                  .join("")
              : `<div style="font-size:12px;color:var(--content-subtle);padding:16px 4px;text-align:center">—</div>`
          }
        </div>`,
        )
        .join("")}
    </div>`;
    return;
  }

  const renderDoneSection = (doneList: TodoNode[], listHasKids: boolean): string => {
    if (doneList.length === 0) return "";
    if (state.activeNav === "completed") {
      return `
        <div class="group-header">
          <span>${escapeHtml(c.groupDone)}</span>
          <span class="group-count">${doneList.length}</span>
        </div>
        ${doneList.map((t) => renderTaskNode(t, 0, today, listHasKids)).join("")}`;
    }
    return `
      <button class="collapse-done-btn ${state.doneCollapsed ? "" : "open"}" id="toggleDoneGroupBtn" type="button">
        <span>${escapeHtml(c.groupDone)} · ${doneList.length}</span>
        <span class="chv">${IC.caret}</span>
      </button>
      ${state.doneCollapsed ? "" : doneList.map((t) => renderTaskNode(t, 0, today, listHasKids)).join("")}`;
  };

  if (state.sortBy === "manual") {
    const openList = items.filter((t) => !t.done);
    const doneList = items.filter((t) => t.done);
    const listHasKids = items.some(
      (t) => t.children.length > 0 || state.inlineSubParentId === t.id,
    );
    container.innerHTML = `
      ${openList.map((t) => renderTaskNode(t, 0, today, listHasKids)).join("")}
      ${renderDoneSection(doneList, listHasKids)}
    `;
    hydrateVisibleImages();
    return;
  }

  const listHasKids = items.some(
    (t) => t.children.length > 0 || state.inlineSubParentId === t.id,
  );

  const openGroups: Array<{ label: string; cls: string; list: TodoNode[] }> = [
    { label: c.groupOverdue, cls: "overdue", list: [] },
    { label: c.groupToday, cls: "", list: [] },
    { label: c.groupUpcoming, cls: "", list: [] },
    { label: c.groupNoDate, cls: "", list: [] },
  ];
  const doneList: TodoNode[] = [];

  for (const t of items) {
    if (t.done) doneList.push(t);
    else if (isOverdue(t, today)) openGroups[0].list.push(t);
    else if (isActiveToday(t, today)) openGroups[1].list.push(t);
    else if (hasAnySchedule(t)) openGroups[2].list.push(t);
    else openGroups[3].list.push(t);
  }

  container.innerHTML =
    openGroups
      .filter((g) => g.list.length > 0)
      .map(
        (g) => `
        <div class="group-header ${g.cls}">
          <span>${escapeHtml(g.label)}</span>
          <span class="group-count">${g.list.length}</span>
        </div>
        ${g.list.map((t) => renderTaskNode(t, 0, today, listHasKids)).join("")}
      `,
      )
      .join("") + renderDoneSection(doneList, listHasKids);

  hydrateVisibleImages();
}

/* ── Column 3: Detail Workbench ── */

function renderDetailSubTree(children: TodoNode[]): string {
  const c = L();
  if (children.length === 0) return "";
  return children
    .map((kid) => {
      const subStat = countSubtasks(kid);
      const sched = formatScheduleLabel(kid);
      return `
        <div>
          <div class="detail-sub-row ${kid.done ? "done" : ""}">
            <button class="check-circle ${kid.done ? "checked" : ""}" data-p="${kid.priority}" data-toggle-done="${escapeHtml(kid.id)}">
              <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.3L5 8.8l4.5-5.3"/></svg>
            </button>
            <span class="detail-sub-title" data-select="${escapeHtml(kid.id)}">${escapeHtml(kid.title)}</span>
            ${sched ? `<span style="font-size:11.5px;color:var(--content-subtle)">${escapeHtml(sched)}</span>` : ""}
            ${subStat.total ? `<span style="font-size:11.5px;color:var(--content-subtle)">${subStat.done}/${subStat.total}</span>` : ""}
            ${kid.images.length ? `<span style="font-size:11.5px;color:var(--content-subtle)">${IC.image} ${kid.images.length}</span>` : ""}
            <div class="detail-sub-actions">
              <button class="icon-btn" style="width:22px;height:22px" data-detail-sub-child="${escapeHtml(kid.id)}" title="${escapeHtml(c.addSubtask)}">${IC.plus}</button>
              <button class="icon-btn danger" style="width:22px;height:22px" data-del-task="${escapeHtml(kid.id)}" title="${escapeHtml(c.deleteBtn)}">${IC.trash}</button>
            </div>
          </div>
          ${kid.children.length > 0 ? `<div class="detail-sub-children">${renderDetailSubTree(kid.children)}</div>` : ""}
        </div>
      `;
    })
    .join("");
}

function renderDetail(): void {
  const c = L();
  const col = document.getElementById("detailCol");
  if (!col) return;
  const found = state.selectedId ? findTaskWithPath(state.selectedId, state.tasks) : null;
  if (!found) {
    col.innerHTML = `<div class="empty-state" style="margin-top:64px">${escapeHtml(c.emptyDetail)}<br/><span>${escapeHtml(c.emptyDetailHint)}</span></div>`;
    return;
  }

  const { task, path } = found;
  const today = todayYMD();
  const overdue = isOverdue(task, today);
  const dateLabel = formatScheduleLabel(task) || c.setDateTime;
  const subStat = countSubtasks(task);
  const pct = subStat.total ? Math.round((subStat.done / subStat.total) * 100) : 0;

  const breadcrumbHtml =
    path.length > 1
      ? `<div class="breadcrumb">
          <span>${escapeHtml(c.hierarchy)}:</span>
          ${path
            .map((node, i) =>
              i < path.length - 1
                ? `<button data-select="${escapeHtml(node.id)}">${escapeHtml(node.title.slice(0, 18))}${node.title.length > 18 ? "…" : ""}</button><span>›</span>`
                : `<span style="color:var(--content)">${escapeHtml(node.title.slice(0, 20))}${node.title.length > 20 ? "…" : ""}</span>`,
            )
            .join("")}
        </div>`
      : "";

  const taskListObj = state.lists.find((l) => l.id === task.listId) ?? state.lists[0];
  const taskProjectLabel = task.projectId
    ? (state.projects.find((p) => p.id === task.projectId)?.name ?? c.unassignedProject)
    : c.unassignedProject;

  col.innerHTML = `
    <div class="detail-topbar">
      <div class="detail-topbar-left">
        <button class="ghost-btn back-btn" id="detailBackBtn">${IC.back}<span>${escapeHtml(c.backBtn)}</span></button>
        <button class="check-circle ${task.done ? "checked" : ""}" data-p="${task.priority}" data-toggle-done="${escapeHtml(task.id)}">
          <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.3L5 8.8l4.5-5.3"/></svg>
        </button>
        <button class="date-trigger-btn ${hasAnySchedule(task) ? (overdue ? "overdue" : "has-date") : ""}" id="detailDateBtn" title="${escapeHtml(dateLabel)}">
          ${IC.calendar}
          <span>${escapeHtml(dateLabel)}</span>
          ${task.repeat !== "none" ? IC.repeat : ""}
        </button>
      </div>
      <div class="header-actions">
        <button class="ghost-btn" id="openReaderBtn" title="${escapeHtml(c.fullscreenBtn)}">${IC.expand}<span>${escapeHtml(c.fullscreenBtn)}</span></button>
        <button class="ghost-btn danger" id="detailDeleteBtn" title="${escapeHtml(c.deleteBtn)}">${IC.trash}<span>${escapeHtml(c.deleteBtn)}</span></button>
      </div>
    </div>

    <div class="detail-body">
      ${breadcrumbHtml}

      <div>
        <textarea class="detail-title-input" id="detailTitleInput" rows="1">${escapeHtml(task.title)}</textarea>
        <div class="detail-meta-strip">
          <button class="prop-select-btn" id="detailPriorityBtn">
            <span class="list-dot" style="background:${PRIORITY_DOTS[task.priority]}"></span>
            <span class="sel-text">${escapeHtml(c.priorityDetail[task.priority])}</span>
            ${IC.chevron}
          </button>
          <button class="prop-select-btn" id="detailListBtn">
            <span class="list-dot" style="background:${escapeHtml(taskListObj?.color ?? "#38bdf8")}"></span>
            <span class="sel-text">${escapeHtml(taskListObj ? listDisplayName(taskListObj) : c.inbox)}</span>
            ${IC.chevron}
          </button>
          ${
            state.projects.length > 0
              ? `<button class="prop-select-btn" id="detailProjectBtn">
                  <span class="sel-text">${escapeHtml(taskProjectLabel)}</span>
                  ${IC.chevron}
                </button>`
              : ""
          }
          ${task.tags
            .map(
              (tg) =>
                `<span class="tag-chip">#${escapeHtml(tg)}<button data-remove-tag="${escapeHtml(tg)}">✕</button></span>`,
            )
            .join("")}
          ${
            state.addingTag
              ? `<input class="inline-tag-input" id="inlineTagInput" type="text" placeholder="${escapeHtml(c.tagPlaceholder)}" />`
              : `<button class="ghost-btn" style="padding:2px 8px" id="addTagBtn">${escapeHtml(c.addTag)}</button>`
          }
        </div>
      </div>

      <!-- 1. Notes -->
      <div class="detail-section">
        <div class="section-head">
          <span class="section-label">${IC.doc}<span>${escapeHtml(c.longTextTitle)}</span></span>
          <div class="section-tools">
            <button class="ghost-btn ${state.notesMode === "preview" ? "active" : ""}" data-notes-mode="preview">${escapeHtml(c.previewTab)}</button>
            <button class="ghost-btn ${state.notesMode === "edit" ? "active" : ""}" data-notes-mode="edit">${escapeHtml(c.editTab)}</button>
          </div>
        </div>
        <div class="notes-box">
          ${
            state.notesMode === "edit"
              ? `<div class="md-toolbar">
                  <div class="md-toolbar-btns">
                    <button data-md-insert="## ">H2</button>
                    <button data-md-insert="**text**">B</button>
                    <button data-md-insert="- ">•</button>
                    <button data-md-insert="- [ ] ">☑</button>
                    <button data-md-insert="> ">“</button>
                    <button data-md-insert="\`\`\`\n\n\`\`\`">&lt;/&gt;</button>
                  </div>
                  <span class="char-count" id="notesCharCount">${escapeHtml(c.charsCount(task.notes.length))}</span>
                </div>
                <textarea class="notes-textarea" id="detailNotesInput" placeholder="${escapeHtml(c.notesPlaceholder)}">${escapeHtml(task.notes)}</textarea>`
              : `<div class="notes-preview" id="detailNotesPreview" title="${escapeHtml(c.dblClickEdit)}">${renderMarkdown(task.notes, c.notesEmpty)}</div>`
          }
        </div>
      </div>

      <!-- 2. Images -->
      <div class="detail-section">
        <div class="section-head">
          <span class="section-label">${IC.image}<span>${escapeHtml(c.imagesTitle(task.images.length))}</span></span>
          <span style="font-size:11px;color:var(--content-subtle)">${escapeHtml(c.dropFooterLeft)}</span>
        </div>
        <div class="img-gallery" id="imgDropzone">
          ${task.images
            .map((im, idx) => {
              const cached = getCachedImageUrl(im.id);
              return `
              <div class="img-card" data-open-lb="${idx}">
                <img data-blob-id="${escapeHtml(im.id)}" ${cached ? `src="${cached}"` : ""} alt="${escapeHtml(im.name)}" />
                <div class="img-card-overlay">
                  <button class="img-card-del" data-del-img="${escapeHtml(im.id)}" title="${escapeHtml(c.deleteBtn)}">✕</button>
                  <span class="img-card-name">${escapeHtml(im.name)} · ${escapeHtml(formatBytes(im.sizeBytes))}</span>
                </div>
              </div>`;
            })
            .join("")}
          <button class="img-add-tile" id="uploadImgBtn">
            ${IC.plus}
            <span>${escapeHtml(c.uploadImg)}</span>
          </button>
        </div>
      </div>

      <!-- 4. Nested Subtasks -->
      <div class="detail-section">
        <div class="section-head">
          <span class="section-label">${IC.branch}<span>${escapeHtml(c.subtasksTitle)} ${subStat.total ? `(${subStat.done}/${subStat.total})` : ""}</span></span>
        </div>
        ${subStat.total > 0 ? `<div class="sub-progress-bar"><i style="width:${pct}%"></i></div>` : ""}
        <div class="detail-sub-tree">
          ${renderDetailSubTree(task.children)}
        </div>
        <div class="sub-add-inline">
          ${IC.plus}
          <input id="detailNewSubInput" type="text" placeholder="${escapeHtml(c.detailSubPlaceholder)}" />
        </div>
      </div>
    </div>
  `;

  const titleEl = document.getElementById("detailTitleInput") as HTMLTextAreaElement | null;
  if (titleEl) {
    titleEl.style.height = "auto";
    titleEl.style.height = `${titleEl.scrollHeight}px`;
  }

  hydrateVisibleImages();
}

/* ── Date & Time Range Popover ── */

let datePickerTarget: { mode: "qa" } | { mode: "task"; taskId: string } | null = null;
let pickerMode: "single" | "range" = "single";
let activeEndpoint: "start" | "end" = "start";
let calYear = new Date().getFullYear();
let calMonth = new Date().getMonth();

function getDateTargetValue(): ScheduleFields {
  if (!datePickerTarget || datePickerTarget.mode === "qa") {
    return {
      startDate: state.qa.startDate,
      startTime: state.qa.startTime,
      dueDate: state.qa.dueDate,
      dueTime: state.qa.dueTime,
      repeat: state.qa.repeat,
    };
  }
  const t = findTaskWithPath(datePickerTarget.taskId, state.tasks)?.task;
  return {
    startDate: t?.startDate ?? "",
    startTime: t?.startTime ?? "",
    dueDate: t?.dueDate ?? "",
    dueTime: t?.dueTime ?? "",
    repeat: t?.repeat ?? "none",
  };
}

function openDatePopover(anchor: HTMLElement, target: { mode: "qa" } | { mode: "task"; taskId: string }): void {
  datePickerTarget = target;
  const cur = getDateTargetValue();
  pickerMode = cur.startDate ? "range" : "single";
  activeEndpoint = cur.startDate && !cur.dueDate ? "end" : "start";

  const refDate = cur.startDate || cur.dueDate;
  if (refDate) {
    const [y, m] = refDate.split("-").map(Number);
    calYear = y || new Date().getFullYear();
    calMonth = (m || 1) - 1;
  } else {
    const now = new Date();
    calYear = now.getFullYear();
    calMonth = now.getMonth();
  }
  renderDatePopover();
  const pop = document.getElementById("datePopover");
  const backdrop = document.getElementById("popoverBackdrop");
  if (!pop || !backdrop) return;
  const rect = anchor.getBoundingClientRect();
  const popW = 316;
  const popH = 445;
  const left = Math.min(window.innerWidth - popW - 10, Math.max(8, rect.left));
  const top = Math.min(window.innerHeight - popH - 10, Math.max(8, rect.bottom + 6));
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
  pop.classList.add("open");
  backdrop.classList.add("open");
  syncQuickAddExpanded();
}

function closeDatePopover(): void {
  datePickerTarget = null;
  document.getElementById("datePopover")?.classList.remove("open");
  document.getElementById("popoverBackdrop")?.classList.remove("open");
  syncQuickAddExpanded();
}

function applySchedulePatch(patch: Partial<ScheduleFields>): void {
  if (!datePickerTarget) return;
  if (datePickerTarget.mode === "qa") {
    Object.assign(state.qa, patch);
    updateQuickAddBadges();
  } else {
    const t = findTaskWithPath(datePickerTarget.taskId, state.tasks)?.task;
    if (t) {
      if (patch.startDate !== undefined) t.startDate = patch.startDate;
      if (patch.startTime !== undefined) t.startTime = patch.startTime;
      if (patch.dueDate !== undefined) t.dueDate = patch.dueDate;
      if (patch.dueTime !== undefined) t.dueTime = patch.dueTime;
      if (patch.repeat !== undefined) t.repeat = patch.repeat;
      t.updatedAt = Date.now();
      schedulePersist();
      renderAll();
    }
  }
  renderDatePopover();
}

function handleCalendarDayPick(ymd: string): void {
  if (pickerMode === "single") {
    applySchedulePatch({ startDate: "", startTime: "", dueDate: ymd });
    return;
  }
  const cur = getDateTargetValue();
  if (activeEndpoint === "start") {
    let nextDue = cur.dueDate;
    if (nextDue && ymd > nextDue) nextDue = ymd;
    activeEndpoint = "end";
    applySchedulePatch({ startDate: ymd, dueDate: nextDue || ymd });
  } else {
    if (cur.startDate && ymd < cur.startDate) {
      applySchedulePatch({ startDate: ymd, dueDate: cur.startDate });
    } else {
      applySchedulePatch({ startDate: cur.startDate || ymd, dueDate: ymd });
    }
    activeEndpoint = "start";
  }
}

function renderDatePopover(): void {
  const pop = document.getElementById("datePopover");
  if (!pop) return;
  const c = L();
  const cur = getDateTargetValue();
  const today = todayYMD();
  const tomorrow = addDaysYMD(today, 1);
  const plus2 = addDaysYMD(today, 2);
  const nextWeek = addDaysYMD(today, 7);

  const firstDay = new Date(calYear, calMonth, 1);
  const startDow = firstDay.getDay();
  const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
  const cells: string[] = [];
  for (let i = 0; i < startDow; i++) cells.push(`<span class="cal-day muted"></span>`);

  const hasRange = pickerMode === "range" && cur.startDate && cur.dueDate;
  for (let d = 1; d <= daysInMonth; d++) {
    const ymd = `${calYear}-${String(calMonth + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const cls = ["cal-day"];
    if (ymd === today) cls.push("today");
    if (hasRange) {
      if (ymd === cur.startDate) cls.push("range-start");
      else if (ymd === cur.dueDate) cls.push("range-end");
      else if (ymd > cur.startDate && ymd < cur.dueDate) cls.push("in-range");
    } else if (ymd === cur.dueDate || ymd === cur.startDate) {
      cls.push("selected");
    }
    cells.push(`<button class="${cls.join(" ")}" data-pick-date="${ymd}">${d}</button>`);
  }

  const quickBarHtml =
    pickerMode === "range"
      ? `<div class="quick-date-grid">
          <button class="qd-btn" data-qr-start="${today}" data-qr-end="${today}">${escapeHtml(c.quickToday)}</button>
          <button class="qd-btn" data-qr-start="${today}" data-qr-end="${tomorrow}">${escapeHtml(c.quick2Days)}</button>
          <button class="qd-btn" data-qr-start="${today}" data-qr-end="${plus2}">${escapeHtml(c.quick3Days)}</button>
          <button class="qd-btn" data-qr-clear="1">${escapeHtml(c.quickClear)}</button>
        </div>`
      : `<div class="quick-date-grid">
          <button class="qd-btn" data-qd="${today}">${escapeHtml(c.quickToday)}</button>
          <button class="qd-btn" data-qd="${tomorrow}">${escapeHtml(c.quickTomorrow)}</button>
          <button class="qd-btn" data-qd="${nextWeek}">${escapeHtml(c.quickNextWeek)}</button>
          <button class="qd-btn" data-qr-clear="1">${escapeHtml(c.quickClear)}</button>
        </div>`;

  const endpointsHtml =
    pickerMode === "range"
      ? `<div class="range-endpoints">
          <button class="endpoint-btn ${activeEndpoint === "start" ? "active" : ""}" data-ep="start">
            <span class="ep-label">${escapeHtml(c.startLabel)}</span>
            <span class="ep-val">${escapeHtml(cur.startDate ? formatDayShort(cur.startDate) : c.unsetDate)}</span>
          </button>
          <span style="color:var(--content-subtle);font-weight:600">→</span>
          <button class="endpoint-btn ${activeEndpoint === "end" ? "active" : ""}" data-ep="end">
            <span class="ep-label">${escapeHtml(c.endLabel)}</span>
            <span class="ep-val">${escapeHtml(cur.dueDate ? formatDayShort(cur.dueDate) : c.unsetDate)}</span>
          </button>
        </div>`
      : "";

  const repeatBtnHtml = `
    <button class="field-select-btn" id="calRepeatBtn">
      <span class="sel-text">${escapeHtml(c.repeatLabels[cur.repeat])}</span>
      ${IC.chevron}
    </button>
  `;

  const timeFieldsHtml =
    pickerMode === "range"
      ? `<div class="time-repeat-row">
          <div class="field-mini">
            <label>${escapeHtml(c.startTimeLabel)}</label>
            <input type="time" id="calStartTimeInput" value="${escapeHtml(cur.startTime)}" />
          </div>
          <div class="field-mini">
            <label>${escapeHtml(c.endTimeLabel)}</label>
            <input type="time" id="calTimeInput" value="${escapeHtml(cur.dueTime)}" />
          </div>
        </div>
        <div class="field-mini">
          <label>${escapeHtml(c.repeatLabel)}</label>
          ${repeatBtnHtml}
        </div>`
      : `<div class="time-repeat-row">
          <div class="field-mini">
            <label>${escapeHtml(c.timeLabel)}</label>
            <input type="time" id="calTimeInput" value="${escapeHtml(cur.dueTime)}" />
          </div>
          <div class="field-mini">
            <label>${escapeHtml(c.repeatLabel)}</label>
            ${repeatBtnHtml}
          </div>
        </div>`;

  pop.innerHTML = `
    <div class="range-mode-seg">
      <button class="${pickerMode === "single" ? "active" : ""}" data-picker-mode="single">${escapeHtml(c.modeSingle)}</button>
      <button class="${pickerMode === "range" ? "active" : ""}" data-picker-mode="range">${escapeHtml(c.modeRange)}</button>
    </div>

    ${endpointsHtml}
    ${quickBarHtml}

    <div class="cal-head">
      <button class="icon-btn" id="calPrev">‹</button>
      <span>${escapeHtml(c.monthHeader(calYear, calMonth))}</span>
      <button class="icon-btn" id="calNext">›</button>
    </div>

    <div class="cal-grid">
      ${c.weekdays.map((w) => `<span class="cal-dow">${escapeHtml(w)}</span>`).join("")}
      ${cells.join("")}
    </div>

    ${timeFieldsHtml}

    <div style="display:flex;justify-content:flex-end">
      <button class="btn-primary-sm" id="calDoneBtn">${escapeHtml(c.confirmOk)}</button>
    </div>
  `;
}

function syncQuickAddExpanded(): void {
  const bar = document.getElementById("qaBar");
  if (!bar) return;
  const input = document.getElementById("qaTitle") as HTMLInputElement | null;
  const hasText = Boolean(input?.value.trim());
  const dateOpen =
    datePickerTarget?.mode === "qa" &&
    Boolean(document.getElementById("datePopover")?.classList.contains("open"));
  const listOpen =
    activeSelectAnchor?.id === "qaListBtn" &&
    Boolean(document.getElementById("selectPopover")?.classList.contains("open"));
  bar.classList.toggle("expanded", hasText || dateOpen || listOpen);
}

function setSearchOpen(open: boolean, focusInput = false): void {
  state.searchOpen = open;
  document.getElementById("toggleSearchBtn")?.classList.toggle("active", open);
  document.getElementById("searchDrawer")?.classList.toggle("open", open);
  if (open && focusInput) {
    (document.getElementById("searchInput") as HTMLInputElement | null)?.focus();
  }
}

function updateQuickAddBadges(): void {
  const c = L();
  const dBtn = document.getElementById("qaDateBtn");
  if (dBtn) {
    const label = formatScheduleLabel(state.qa);
    dBtn.classList.toggle("has-val", Boolean(label));
    const sp = dBtn.querySelector("span");
    if (sp) sp.textContent = label || c.dateTime;
  }
  const pBtn = document.getElementById("qaPriorityBtn");
  if (pBtn) {
    pBtn.classList.toggle("has-val", state.qa.priority < 3);
    const dot = document.getElementById("qaPrioDot");
    if (dot) dot.style.background = PRIORITY_DOTS[state.qa.priority];
    const sp = pBtn.querySelector("span:last-child");
    if (sp) sp.textContent = c.priorityLabels[state.qa.priority];
  }
  syncQuickAddExpanded();
}

/* ── Images & Lightbox ── */

let lbIndex = 0;
let lbZoom = 1;

async function addImagesToSelectedTask(fileList: FileList | File[]): Promise<void> {
  const found = state.selectedId ? findTaskWithPath(state.selectedId, state.tasks) : null;
  if (!found) return;
  const files = Array.from(fileList).filter((f) => f.type.startsWith("image/"));
  if (files.length === 0) return;

  let added = 0;
  for (const file of files) {
    try {
      const meta = await processAndStoreImage(file);
      found.task.images.push(meta);
      added++;
    } catch (err) {
      window.mcode.log.error(`Failed to store image: ${String(err)}`);
    }
  }
  if (added > 0) {
    found.task.updatedAt = Date.now();
    await persistNow();
    renderAll();
    showToast(L().toastImgAdded(added));
  }
}

async function openLightbox(idx: number): Promise<void> {
  const found = state.selectedId ? findTaskWithPath(state.selectedId, state.tasks) : null;
  const imgs = found?.task.images ?? [];
  if (imgs.length === 0) return;
  lbIndex = (idx + imgs.length) % imgs.length;
  lbZoom = 1;
  const meta = imgs[lbIndex];
  const url = await resolveImageUrl(meta.id);
  if (!url) return;
  const imgEl = document.getElementById("lightboxImg") as HTMLImageElement | null;
  const capEl = document.getElementById("lightboxCaption");
  const mask = document.getElementById("lightboxMask");
  if (!imgEl || !capEl || !mask) return;
  imgEl.src = url;
  imgEl.style.transform = `scale(${lbZoom})`;
  const dim = meta.width && meta.height ? ` · ${meta.width}×${meta.height}` : "";
  capEl.textContent = `${meta.name} (${formatBytes(meta.sizeBytes)}${dim}) · ${lbIndex + 1}/${imgs.length}`;
  mask.classList.add("open");
}

/* ── Fullscreen Reader / Editor ── */

function openReaderModal(): void {
  const found = state.selectedId ? findTaskWithPath(state.selectedId, state.tasks) : null;
  if (!found) return;
  const titleEl = document.getElementById("readerModalTitle");
  const ta = document.getElementById("readerTextarea") as HTMLTextAreaElement | null;
  const prev = document.getElementById("readerPreview");
  const mask = document.getElementById("readerModalMask");
  if (!titleEl || !ta || !prev || !mask) return;
  titleEl.textContent = found.task.title;
  ta.value = found.task.notes;
  prev.innerHTML = renderMarkdown(found.task.notes, L().notesEmpty);
  mask.classList.add("open");
}

/* ── Mutations ── */

function createTaskNode(title: string, opts?: Partial<TodoNode>): TodoNode {
  const now = Date.now();
  return {
    id: uid("t"),
    title: title.trim(),
    listId: opts?.listId ?? state.qa.listId ?? "inbox",
    projectId:
      opts?.projectId !== undefined
        ? opts.projectId
        : state.filterProjectId === "__all__"
          ? null
          : state.filterProjectId,
    priority: opts?.priority ?? state.qa.priority,
    done: false,
    startDate: opts?.startDate ?? "",
    startTime: opts?.startTime ?? "",
    dueDate: opts?.dueDate ?? "",
    dueTime: opts?.dueTime ?? "",
    repeat: opts?.repeat ?? "none",
    tags: opts?.tags ? [...opts.tags] : [],
    notes: opts?.notes ?? "",
    images: [],
    children: [],
    createdAt: now,
    updatedAt: now,
  };
}

function submitQuickAdd(): void {
  const input = document.getElementById("qaTitle") as HTMLInputElement | null;
  const title = input?.value.trim() ?? "";
  if (!title) return;

  let listId = state.qa.listId;
  if (state.activeNav.startsWith("list:")) listId = state.activeNav.slice(5);
  else if (state.activeNav === "inbox") listId = "inbox";

  const hasQaDate = Boolean(state.qa.startDate || state.qa.dueDate);
  const dueDate = hasQaDate ? state.qa.dueDate : state.activeNav === "today" ? todayYMD() : "";
  const tags = state.activeNav.startsWith("tag:") ? [state.activeNav.slice(4)] : [];

  const node = createTaskNode(title, {
    listId,
    startDate: state.qa.startDate,
    startTime: state.qa.startDate ? state.qa.startTime : "",
    dueDate,
    dueTime: dueDate ? state.qa.dueTime : "",
    repeat: state.qa.repeat,
    tags,
  });

  state.tasks.unshift(node);
  state.selectedId = node.id;
  if (input) input.value = "";
  schedulePersist();
  renderAll();
  showToast(L().toastCreated);
}

function addSubtaskTo(parentId: string, title: string): void {
  const trimmed = title.trim();
  if (!trimmed) return;
  const found = findTaskWithPath(parentId, state.tasks);
  if (!found) return;
  const kid = createTaskNode(trimmed, {
    listId: found.task.listId,
    projectId: found.task.projectId,
    priority: 2,
    startDate: "",
    startTime: "",
    dueDate: "",
    dueTime: "",
    repeat: "none",
  });
  found.task.children.push(kid);
  found.task.updatedAt = Date.now();
  state.expandedIds.add(parentId);
  schedulePersist();
  renderAll();
  showToast(L().toastSubCreated);
}

function toggleTaskDone(id: string): void {
  const found = findTaskWithPath(id, state.tasks);
  if (!found) return;
  const t = found.task;
  if (!t.done && t.repeat !== "none") {
    const next = advanceScheduleForRepeat(t.startDate, t.dueDate, t.repeat);
    t.startDate = next.startDate;
    t.dueDate = next.dueDate;
    t.updatedAt = Date.now();
    schedulePersist();
    renderAll();
    showToast(L().toastRepeated(formatScheduleLabel(t)));
    return;
  }
  t.done = !t.done;
  t.updatedAt = Date.now();
  schedulePersist();
  renderAll();
  if (t.done) showToast(L().toastDone);
}

function markTaskTombstones(node: TodoNode, ts = Date.now()): void {
  state.tombstones[node.id] = ts;
  for (const kid of node.children) markTaskTombstones(kid, ts);
}

function clearTaskTombstones(node: TodoNode, ts = Date.now()): void {
  delete state.tombstones[node.id];
  node.updatedAt = ts;
  for (const kid of node.children) clearTaskTombstones(kid, ts);
}

/** Smart delete: empty leaf tasks delete instantly with Undo; rich tasks ask confirmation. */
function requestDeleteTask(id: string): void {
  const found = findTaskWithPath(id, state.tasks);
  if (!found) return;
  const t = found.task;
  const subCount = countSubtasks(t).total;
  const isRich = subCount > 0 || t.images.length > 0 || t.notes.trim().length > 20;

  if (!isRich) {
    const parentId = found.path.length > 1 ? found.path[found.path.length - 2].id : null;
    const idx = found.parentList.findIndex((x) => x.id === id);
    if (idx < 0) return;
    const [removed] = found.parentList.splice(idx, 1);
    markTaskTombstones(removed);
    if (state.selectedId === id) {
      state.selectedId = parentId ?? state.tasks[0]?.id ?? null;
      if (document.documentElement.dataset.layout === "sidebar" && !parentId) {
        document.getElementById("detailCol")?.classList.remove("mobile-open");
      }
    }
    schedulePersist();
    renderAll();
    showToast(L().toastDeleted, { node: removed, parentId, index: idx });
    return;
  }

  openConfirm(L().confirmDelTitle, L().confirmDelDesc(t.title, subCount), () => {
    void deleteTaskPermanently(t.id);
  });
}

async function deleteTaskPermanently(id: string): Promise<void> {
  const found = findTaskWithPath(id, state.tasks);
  if (!found) return;
  const parentId = found.path.length > 1 ? found.path[found.path.length - 2].id : null;
  const imgIds = collectImageIds(found.task);
  const idx = found.parentList.findIndex((t) => t.id === id);
  if (idx >= 0) {
    const [removed] = found.parentList.splice(idx, 1);
    markTaskTombstones(removed);
  }

  if (state.selectedId === id || !findTaskWithPath(state.selectedId ?? "", state.tasks)) {
    state.selectedId = parentId ?? state.tasks[0]?.id ?? null;
  }

  for (const imgId of imgIds) {
    revokeImageUrl(imgId);
    await deleteImageBlob(imgId);
  }
  await persistNow();
  renderAll();
  if (document.documentElement.dataset.layout === "sidebar" && !parentId) {
    document.getElementById("detailCol")?.classList.remove("mobile-open");
  }
  showToast(L().toastDeleted);
}

function undoLastDelete(): void {
  if (!lastUndo) return;
  const { node, parentId, index } = lastUndo;
  lastUndo = null;
  clearTaskTombstones(node);
  if (parentId) {
    const parent = findTaskWithPath(parentId, state.tasks)?.task;
    if (parent) {
      parent.children.splice(Math.min(index, parent.children.length), 0, node);
      state.expandedIds.add(parentId);
    } else {
      state.tasks.unshift(node);
    }
  } else {
    state.tasks.splice(Math.min(index, state.tasks.length), 0, node);
  }
  state.selectedId = node.id;
  schedulePersist();
  renderAll();
  showToast(L().toastRestored);
}

/* ── Cloud Sync Engine & Configuration Modal (Default Local, Optional Google Drive) ── */

const SYNC_UPLOADED_IMGS_KEY = "mcode-todos-synced-images";

const GAS_SCRIPT_TEMPLATE = `// Google Apps Script — Mcode Todos Sync Endpoint
// 部署步骤：
// 1. 打开 https://script.google.com 新建项目，粘贴本脚本
// 2. 修改下方的 SECRET_TOKEN 为你自己的强随机密钥
// 3. 点击「部署 -> 新建部署 -> Web 应用」，执行身份选「我」，谁可以访问选「任何人」
// 4. 复制生成的 Web App URL，连同密钥填入 Mcode Todos 同步设置

const SECRET_TOKEN = "REPLACE_WITH_YOUR_SECRET_TOKEN";
const FOLDER_NAME = "McodeTodosSync";
const SNAPSHOT_NAME = "mcode-todos-snapshot.json";

function getSyncFolder() {
  const it = DriveApp.getFoldersByName(FOLDER_NAME);
  return it.hasNext() ? it.next() : DriveApp.createFolder(FOLDER_NAME);
}

function findFile(folder, name) {
  const it = folder.getFilesByName(name);
  return it.hasNext() ? it.next() : null;
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function doGet(e) {
  const p = e && e.parameter ? e.parameter : {};
  if (p.token !== SECRET_TOKEN) return jsonOut({ ok: false, error: "Unauthorized" });
  const action = p.action || "ping";
  if (action === "ping") {
    return jsonOut({ ok: true, email: Session.getEffectiveUser().getEmail() || "ok" });
  }
  const folder = getSyncFolder();
  if (action === "pull") {
    const file = findFile(folder, SNAPSHOT_NAME);
    return jsonOut({ ok: true, payload: file ? JSON.parse(file.getBlob().getDataAsString("UTF-8")) : null });
  }
  if (action === "getImage") {
    const file = findFile(folder, "img-" + p.id + ".json");
    return jsonOut({ ok: true, image: file ? JSON.parse(file.getBlob().getDataAsString("UTF-8")) : null });
  }
  return jsonOut({ ok: false, error: "Unknown action" });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const body = JSON.parse(e.postData.contents || "{}");
    if (body.token !== SECRET_TOKEN) return jsonOut({ ok: false, error: "Unauthorized" });
    const folder = getSyncFolder();
    if (body.action === "push") {
      const content = JSON.stringify(body.payload);
      const existing = findFile(folder, SNAPSHOT_NAME);
      if (existing) existing.setContent(content);
      else folder.createFile(SNAPSHOT_NAME, content, MimeType.PLAIN_TEXT);
      return jsonOut({ ok: true, updatedAt: Date.now() });
    }
    if (body.action === "putImage") {
      const im = body.image;
      const name = "img-" + im.id + ".json";
      const content = JSON.stringify(im);
      const existing = findFile(folder, name);
      if (!existing) folder.createFile(name, content, MimeType.PLAIN_TEXT);
      return jsonOut({ ok: true });
    }
    return jsonOut({ ok: false, error: "Unknown action" });
  } finally {
    lock.releaseLock();
  }
}`;

function loadUploadedImageSet(): Set<string> {
  try {
    const raw = window.localStorage.getItem(SYNC_UPLOADED_IMGS_KEY);
    if (raw) {
      const arr = JSON.parse(raw) as unknown;
      if (Array.isArray(arr)) return new Set(arr.map(String));
    }
  } catch {
    // ignore
  }
  return new Set();
}

function saveUploadedImageSet(set: Set<string>): void {
  try {
    window.localStorage.setItem(SYNC_UPLOADED_IMGS_KEY, JSON.stringify(Array.from(set)));
  } catch {
    // ignore
  }
}

const SYNC_UI_ENABLED = false;
let hasBuiltinOAuthClient = false;

function isSyncConfigured(cfg = state.syncCfg): boolean {
  if (!SYNC_UI_ENABLED) return false;
  if (cfg.syncProvider === "gas") {
    return Boolean(cfg.gasEndpointUrl.trim() && cfg.gasSecretToken.trim());
  }
  if (cfg.syncProvider === "gdrive_oauth") {
    return Boolean(
      (cfg.gdriveClientId.trim() || hasBuiltinOAuthClient) && cfg.gdriveRefreshToken.trim(),
    );
  }
  return false;
}

function formatSyncTime(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function updateSyncStatusButton(): void {
  const btn = document.getElementById("syncStatusBtn");
  if (!btn) return;
  const zh = state.locale === "zh";
  const phase: SyncPhase =
    state.syncCfg.syncProvider === "local"
      ? "local"
      : state.syncPhase === "local"
        ? isSyncConfigured()
          ? "idle"
          : "local"
        : state.syncPhase;
  btn.dataset.syncState = phase;

  if (phase === "local") {
    btn.title = zh ? "数据同步：仅本地（点击配置云同步）" : "Sync: Local only (click to configure)";
  } else if (phase === "syncing") {
    btn.title = zh ? "正在同步至 Google Drive…" : "Syncing with Google Drive…";
  } else if (phase === "synced") {
    const tm = formatSyncTime(state.lastSyncedAt);
    btn.title = zh ? `已同步${tm ? ` (${tm})` : ""}` : `Synced${tm ? ` (${tm})` : ""}`;
  } else if (phase === "error") {
    btn.title = zh ? `同步失败：${state.syncError}` : `Sync error: ${state.syncError}`;
  } else {
    btn.title = zh ? "Google Drive 同步已启用（点击设置或立即同步）" : "Google Drive sync ready";
  }
}

let syncInFlight: Promise<boolean> | null = null;
let autoSyncTimer: number | null = null;
let lastFocusSyncAt = 0;

function scheduleAutoSync(): void {
  if (!state.syncCfg.syncAuto || !isSyncConfigured()) return;
  if (autoSyncTimer !== null) window.clearTimeout(autoSyncTimer);
  autoSyncTimer = window.setTimeout(() => {
    autoSyncTimer = null;
    void runCloudSync(true);
  }, 2200);
}

async function runCloudSync(silent = false): Promise<boolean> {
  if (!isSyncConfigured()) {
    state.syncPhase = "local";
    updateSyncStatusButton();
    return false;
  }
  if (syncInFlight) return syncInFlight;

  syncInFlight = (async () => {
    const zh = state.locale === "zh";
    state.syncPhase = "syncing";
    state.syncError = "";
    updateSyncStatusButton();
    if (document.getElementById("syncModalMask")?.classList.contains("open")) renderSyncModal();

    try {
      const pullRes = await window.mcode.plugin.request<{ payload: RemoteTodosPayload | null }>(
        "sync.pull",
      );
      const remote = pullRes?.payload ?? null;
      const localMaxUpdated = Math.max(
        0,
        ...flattenTasks(state.tasks).map((t) => t.updatedAt || 0),
        ...Object.values(state.tombstones),
      );
      const localPayload: RemoteTodosPayload = {
        schemaVersion: 1,
        updatedAt: localMaxUpdated,
        tasks: state.tasks,
        lists: state.lists,
        sortBy: state.sortBy,
        tombstones: state.tombstones,
      };

      const merged = mergeRemotePayloads(localPayload, remote);
      const mergedImgIds = Array.from(new Set(collectAllImageIds(merged.tasks)));
      const localImgKeys = new Set(await listStoredImageIds());
      const uploadedSet = loadUploadedImageSet();

      // Upload local images not yet uploaded
      for (const imgId of mergedImgIds) {
        if (localImgKeys.has(imgId) && !uploadedSet.has(imgId)) {
          const rec = await getImageBlob(imgId);
          if (rec) {
            const base64 = await blobToBase64(rec.blob);
            await window.mcode.plugin.request("sync.uploadImage", {
              image: { id: rec.id, mimeType: rec.mimeType, name: rec.name, base64 },
            });
            uploadedSet.add(imgId);
          }
        }
      }

      // Download remote images missing locally
      for (const imgId of mergedImgIds) {
        if (!localImgKeys.has(imgId)) {
          const dl = await window.mcode.plugin.request<{
            image: { id: string; mimeType: string; name: string; base64: string } | null;
          }>("sync.downloadImage", { imageId: imgId });
          if (dl?.image?.base64) {
            const blob = base64ToBlob(dl.image.base64, dl.image.mimeType);
            await putImageBlob({
              id: dl.image.id,
              blob,
              mimeType: dl.image.mimeType,
              name: dl.image.name,
              sizeBytes: blob.size,
              createdAt: Date.now(),
            });
            uploadedSet.add(imgId);
          }
        }
      }
      saveUploadedImageSet(uploadedSet);

      // Push merged snapshot back to Drive
      await window.mcode.plugin.request("sync.push", { payload: merged });

      state.tasks = merged.tasks;
      state.lists = merged.lists;
      state.sortBy = merged.sortBy;
      state.tombstones = merged.tombstones;
      state.lastSyncedAt = Date.now();
      state.syncPhase = "synced";
      state.syncError = "";

      await persistNow(false);
      renderAll();
      updateSyncStatusButton();
      if (document.getElementById("syncModalMask")?.classList.contains("open")) renderSyncModal();
      if (!silent) showToast(zh ? "已完成双向同步" : "Cloud sync completed");
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      state.syncPhase = "error";
      state.syncError = msg;
      updateSyncStatusButton();
      if (document.getElementById("syncModalMask")?.classList.contains("open")) renderSyncModal();
      if (!silent) showToast(zh ? `同步失败：${msg}` : `Sync failed: ${msg}`);
      return false;
    } finally {
      syncInFlight = null;
    }
  })();

  return syncInFlight;
}

/* ── Sync Configuration Modal ── */

let syncDraft: SyncConfig | null = null;
let showGasScript = false;
let showSyncAdvanced = false;
let syncBusyMsg = "";

function openSyncModal(): void {
  syncDraft = { ...state.syncCfg };
  syncBusyMsg = "";
  showSyncAdvanced = state.syncCfg.syncProvider === "gas";
  renderSyncModal();
  document.getElementById("syncModalMask")?.classList.add("open");
}

function closeSyncModal(): void {
  syncDraft = null;
  document.getElementById("syncModalMask")?.classList.remove("open");
}

function readDraftInputsIntoSyncDraft(): void {
  if (!syncDraft) return;
  const val = (id: string) =>
    (document.getElementById(id) as HTMLInputElement | null)?.value ?? "";
  const chk = (id: string) =>
    Boolean((document.getElementById(id) as HTMLInputElement | null)?.checked);

  if (document.getElementById("syncGasUrlInput")) syncDraft.gasEndpointUrl = val("syncGasUrlInput").trim();
  if (document.getElementById("syncGasTokenInput")) syncDraft.gasSecretToken = val("syncGasTokenInput").trim();
  if (document.getElementById("syncOAuthClientId")) syncDraft.gdriveClientId = val("syncOAuthClientId").trim();
  if (document.getElementById("syncOAuthSecret")) syncDraft.gdriveClientSecret = val("syncOAuthSecret").trim();
  if (document.getElementById("syncProxyInput")) syncDraft.syncProxyUrl = val("syncProxyInput").trim();
  if (document.getElementById("syncAutoCheckbox")) syncDraft.syncAuto = chk("syncAutoCheckbox");
}

async function persistSyncConfig(cfg: SyncConfig): Promise<void> {
  state.syncCfg = { ...cfg };
  await window.mcode.settings.set({
    syncProvider: cfg.syncProvider,
    syncAuto: cfg.syncAuto,
    syncProxyUrl: cfg.syncProxyUrl,
    gasEndpointUrl: cfg.gasEndpointUrl,
    gasSecretToken: cfg.gasSecretToken,
    gdriveClientId: cfg.gdriveClientId,
    gdriveClientSecret: cfg.gdriveClientSecret,
    gdriveRefreshToken: cfg.gdriveRefreshToken,
    gdriveAccountEmail: cfg.gdriveAccountEmail,
  });
  state.syncPhase = cfg.syncProvider === "local" ? "local" : isSyncConfigured(cfg) ? "idle" : "local";
  state.syncError = "";
  updateSyncStatusButton();
}

function renderSyncModal(): void {
  const card = document.getElementById("syncModalCard");
  if (!card) return;
  const draft = syncDraft ?? state.syncCfg;
  const zh = state.locale === "zh";

  const pillCls =
    state.syncPhase === "synced"
      ? "synced"
      : state.syncPhase === "syncing"
        ? "syncing"
        : state.syncPhase === "error"
          ? "error"
          : "";
  const pillText =
    state.syncPhase === "local"
      ? zh
        ? "仅本地"
        : "Local Only"
      : state.syncPhase === "syncing"
        ? zh
          ? "同步中…"
          : "Syncing…"
        : state.syncPhase === "synced"
          ? zh
            ? `已同步 ${formatSyncTime(state.lastSyncedAt)}`
            : `Synced ${formatSyncTime(state.lastSyncedAt)}`
          : state.syncPhase === "error"
            ? zh
              ? "连接异常"
              : "Error"
            : zh
              ? "已就绪"
              : "Ready";

  const isCloud = draft.syncProvider !== "local";
  const topModeCards = [
    {
      id: "local",
      name: zh ? "仅本地（默认）" : "Local Only",
      desc: zh ? "数据仅存本机，无需任何登录" : "Stored locally on this device",
    },
    {
      id: "cloud",
      name: zh ? "Google Drive 云同步" : "Google Drive Sync",
      desc: zh ? "登录 Google 账号后多端自动同步" : "Sign in with Google to sync",
    },
  ];

  const googleLogoSvg = `<svg width="16" height="16" viewBox="0 0 24 24"><path fill="#4285F4" d="M23.5 12.3c0-.8-.1-1.6-.2-2.3H12v4.5h6.5c-.3 1.5-1.1 2.8-2.4 3.6v3h3.9c2.3-2.1 3.5-5.2 3.5-8.8z"/><path fill="#34A853" d="M12 24c3.2 0 6-1.1 8-2.9l-3.9-3c-1.1.7-2.5 1.2-4.1 1.2-3.1 0-5.8-2.1-6.8-5H1.2v3.1C3.2 21.3 7.3 24 12 24z"/><path fill="#FBBC05" d="M5.2 14.3c-.2-.7-.4-1.5-.4-2.3s.1-1.6.4-2.3V6.6H1.2C.4 8.2 0 10.1 0 12s.4 3.8 1.2 5.4l4-3.1z"/><path fill="#EA4335" d="M12 4.8c1.8 0 3.3.6 4.6 1.8l3.4-3.4C17.9 1.2 15.2 0 12 0 7.3 0 3.2 2.7 1.2 6.6l4 3.1c1-2.9 3.7-4.9 6.8-4.9z"/></svg>`;

  const hasClientId = Boolean(draft.gdriveClientId.trim() || hasBuiltinOAuthClient);
  const authed = Boolean(draft.gdriveRefreshToken);

  let providerBody = "";
  if (!isCloud) {
    providerBody = `
      <div class="sync-info-box">
        ${
          zh
            ? "当前为<b>纯本地模式</b>，所有任务、子任务、笔记和图片仅存储在当前设备。切换到右侧「Google Drive 云同步」并登录你的 Google 账号即可在多台设备间自动双向同步，已有本地数据不会丢失。"
            : "Running in <b>Local-Only mode</b>. Switch to Google Drive Sync and sign in anytime to sync across devices without losing local data."
        }
      </div>`;
  } else {
    let primaryCard = "";
    if (draft.syncProvider === "gas") {
      primaryCard = `
        <div class="sync-field">
          <label class="sync-field-label"><span>Apps Script Web App URL</span></label>
          <input class="sync-input" id="syncGasUrlInput" type="url" placeholder="https://script.google.com/macros/s/.../exec" value="${escapeHtml(draft.gasEndpointUrl)}" />
        </div>
        <div class="sync-field">
          <label class="sync-field-label"><span>${zh ? "访问密钥 (SECRET_TOKEN)" : "Secret Token"}</span></label>
          <div class="sync-input-row">
            <input class="sync-input" id="syncGasTokenInput" type="password" placeholder="${zh ? "与脚本内 SECRET_TOKEN 一致" : "Matches SECRET_TOKEN"}" value="${escapeHtml(draft.gasSecretToken)}" />
            <button class="btn-secondary-sm" id="syncGenTokenBtn" type="button">${zh ? "生成密钥" : "Generate"}</button>
          </div>
        </div>
        <div>
          <button class="ghost-btn" id="toggleGasScriptBtn" type="button" style="padding-left:2px">
            <span>${showGasScript ? (zh ? "▾ 收起服务端部署脚本" : "▾ Hide script") : (zh ? "▸ 查看 / 复制 Apps Script 服务端脚本" : "▸ View / Copy Apps Script code")}</span>
          </button>
          ${
            showGasScript
              ? `<div class="gas-script-box" style="margin-top:6px">
                  <div class="gas-script-head">
                    <span>Code.gs (Google Apps Script)</span>
                    <button class="btn-secondary-sm" id="copyGasScriptBtn" type="button" style="padding:2px 9px">${zh ? "复制脚本" : "Copy"}</button>
                  </div>
                  <pre class="gas-script-code">${escapeHtml(GAS_SCRIPT_TEMPLATE)}</pre>
                </div>`
              : ""
          }
        </div>`;
    } else if (authed) {
      primaryCard = `
        <div class="sync-account-card">
          <div class="sync-account-meta">
            <strong>${escapeHtml(draft.gdriveAccountEmail || (zh ? "已登录 Google 账号" : "Google Account Connected"))}</strong>
            <span>${zh ? "已连接 Google Drive 专属同步空间，数据自动双向合并" : "Connected to Google Drive appDataFolder"}</span>
          </div>
          <button class="btn-secondary-sm" id="syncOAuthLogoutBtn" type="button">${zh ? "退出登录" : "Sign out"}</button>
        </div>`;
    } else if (hasClientId) {
      primaryCard = `
        <div class="sync-hero-card">
          <h4>${zh ? "登录你的 Google 账号即可开始同步" : "Sign in with Google to start syncing"}</h4>
          <p>${zh ? "待办任务与图片将安全保存在你 Google Drive 的应用专属隐藏空间中，不占用或打乱网盘文件。" : "Your tasks & images are stored privately in your Google Drive appDataFolder."}</p>
          <button class="google-signin-btn" id="syncOAuthLoginBtn" type="button">
            ${googleLogoSvg}
            <span>${zh ? "使用 Google 账号登录" : "Sign in with Google"}</span>
          </button>
        </div>`;
    } else {
      primaryCard = `
        <div class="sync-info-box">
          ${
            zh
              ? "<b>首次配置提示：</b>尚未内置通用 Google Client ID。请在 <code style=\"font-size:11px\">Google Cloud Console → 凭据 → 创建 OAuth 客户端 ID（应用类型选「桌面应用」）</code>，将得到的 Client ID 填在下方即可一键登录（后续版本若内置默认 ID 则直接免填）。"
              : "<b>First-time setup:</b> Enter a Desktop OAuth Client ID from Google Cloud Console to sign in."
          }
        </div>
        <div class="sync-field">
          <label class="sync-field-label"><span>Google OAuth Client ID</span></label>
          <input class="sync-input" id="syncOAuthClientId" type="text" placeholder="xxxxxx.apps.googleusercontent.com" value="${escapeHtml(draft.gdriveClientId)}" />
        </div>
        <div class="sync-field">
          <label class="sync-field-label"><span>${zh ? "Client Secret（若桌面端凭据包含请一并填入）" : "Client Secret (if issued)"}</span></label>
          <input class="sync-input" id="syncOAuthSecret" type="password" placeholder="GOCSPX-..." value="${escapeHtml(draft.gdriveClientSecret)}" />
        </div>
        <div style="display:flex;justify-content:center;padding-top:2px">
          <button class="google-signin-btn" id="syncOAuthLoginBtn" type="button">
            ${googleLogoSvg}
            <span>${zh ? "使用 Google 账号登录" : "Sign in with Google"}</span>
          </button>
        </div>`;
    }

    const advOAuthFields =
      draft.syncProvider === "gdrive_oauth" && hasClientId
        ? `
          <div class="sync-field">
            <label class="sync-field-label"><span>${zh ? "自定义 OAuth Client ID（可选覆盖）" : "Custom OAuth Client ID (optional)"}</span></label>
            <input class="sync-input" id="syncOAuthClientId" type="text" placeholder="xxxxxx.apps.googleusercontent.com" value="${escapeHtml(draft.gdriveClientId)}" />
          </div>
          <div class="sync-field">
            <label class="sync-field-label"><span>${zh ? "自定义 Client Secret（可选）" : "Custom Client Secret (optional)"}</span></label>
            <input class="sync-input" id="syncOAuthSecret" type="password" placeholder="GOCSPX-..." value="${escapeHtml(draft.gdriveClientSecret)}" />
          </div>`
        : "";

    const advSection = `
      <div>
        <button class="ghost-btn" id="toggleSyncAdvancedBtn" type="button" style="padding-left:2px">
          <span>${showSyncAdvanced ? (zh ? "▾ 收起高级选项" : "▾ Hide advanced") : (zh ? "▸ 高级设置（连接方式 / 代理 / 自定义凭证）" : "▸ Advanced (Method / Proxy / Custom ID)")}</span>
        </button>
        ${
          showSyncAdvanced
            ? `<div class="sync-adv-box" style="margin-top:6px">
                <div class="sync-field">
                  <label class="sync-field-label"><span>${zh ? "同步连接方式" : "Connection Method"}</span></label>
                  <div class="seg-group" style="width:fit-content">
                    <button class="seg-btn ${draft.syncProvider === "gdrive_oauth" ? "active" : ""}" data-sync-submode="gdrive_oauth" type="button">${zh ? "Google 账号登录（推荐）" : "Google OAuth"}</button>
                    <button class="seg-btn ${draft.syncProvider === "gas" ? "active" : ""}" data-sync-submode="gas" type="button">Apps Script</button>
                  </div>
                </div>
                <label class="sync-check-row">
                  <span>${zh ? "数据变更及切回窗口时自动同步" : "Auto-sync on changes & window focus"}</span>
                  <input id="syncAutoCheckbox" type="checkbox" ${draft.syncAuto ? "checked" : ""} />
                </label>
                <div class="sync-field">
                  <label class="sync-field-label"><span>${zh ? "HTTP 代理地址（可选，访问 Google 受限时填写）" : "HTTP Proxy URL (optional)"}</span></label>
                  <input class="sync-input" id="syncProxyInput" type="text" placeholder="http://127.0.0.1:7890" value="${escapeHtml(draft.syncProxyUrl)}" />
                </div>
                ${advOAuthFields}
              </div>`
            : ""
        }
      </div>`;

    providerBody = `${primaryCard}${advSection}`;
  }

  card.innerHTML = `
    <div class="sync-modal-head">
      <div class="sync-modal-title-wrap">
        <span class="sync-modal-title">${zh ? "云端同步设置" : "Cloud Sync Settings"}</span>
        <span class="sync-pill ${pillCls}">${escapeHtml(syncBusyMsg || pillText)}</span>
      </div>
      <button class="icon-btn" id="syncModalCloseBtn" type="button">✕</button>
    </div>

    <div class="sync-modal-body">
      <div class="sync-mode-grid two-col">
        ${topModeCards
          .map((m) => {
            const active = m.id === "local" ? !isCloud : isCloud;
            return `
          <button class="sync-mode-card ${active ? "active" : ""}" data-sync-mode="${m.id}" type="button">
            <span class="sync-mode-name">${escapeHtml(m.name)}</span>
            <span class="sync-mode-desc">${escapeHtml(m.desc)}</span>
          </button>`;
          })
          .join("")}
      </div>

      ${providerBody}
      ${state.syncError && isCloud ? `<div class="sync-error-banner">${escapeHtml(state.syncError)}</div>` : ""}
    </div>

    <div class="sync-modal-foot">
      <div class="sync-foot-group">
        ${
          isCloud
            ? `<button class="btn-secondary-sm" id="syncTestBtn" type="button">${zh ? "测试连接" : "Test"}</button>
               <button class="btn-secondary-sm" id="syncNowBtn" type="button">${zh ? "立即同步" : "Sync Now"}</button>`
            : ""
        }
      </div>
      <div class="sync-foot-group">
        <button class="btn-secondary-sm" id="syncCancelBtn" type="button">${escapeHtml(L().cancelBtn)}</button>
        <button class="btn-primary-sm" id="syncSaveBtn" type="button">${zh ? "保存设置" : "Save"}</button>
      </div>
    </div>
  `;
}

/* ── Master Render ── */

function renderAll(): void {
  applyStaticLabels();
  renderNav();
  renderTaskList();
  renderDetail();
  updateQuickAddBadges();
}

/* ── Event Wiring ── */

function bindEvents(): void {
  document.addEventListener("click", (e) => {
    const target = e.target as HTMLElement;

    // Custom Select Menu backdrop & option pick
    if (target.closest("#selectBackdrop")) {
      closeSelectMenu();
      return;
    }
    const selOptBtn = target.closest<HTMLElement>("[data-select-opt]");
    if (selOptBtn && selOptBtn.dataset.selectOpt !== undefined) {
      const val = selOptBtn.dataset.selectOpt;
      const fn = activeSelectHandler;
      closeSelectMenu();
      fn?.(val);
      return;
    }

    // Custom Select Triggers
    const qaListTrigger = target.closest<HTMLElement>("#qaListBtn");
    if (qaListTrigger) {
      openSelectMenu(
        qaListTrigger,
        state.lists.map((l) => ({ value: l.id, label: listDisplayName(l), dotColor: l.color })),
        state.qa.listId,
        (val) => {
          state.qa.listId = val;
          renderNav();
        },
      );
      return;
    }

    const projectScopeTrigger = target.closest<HTMLElement>("#projectScopeBtn");
    if (projectScopeTrigger) {
      openSelectMenu(
        projectScopeTrigger,
        [
          { value: "__all__", label: L().allProjects },
          ...state.projects.map((p) => ({ value: p.id, label: p.name })),
        ],
        state.filterProjectId,
        (val) => {
          state.filterProjectId = val;
          renderAll();
        },
      );
      return;
    }

    const detailPrioTrigger = target.closest<HTMLElement>("#detailPriorityBtn");
    if (detailPrioTrigger && state.selectedId) {
      const found = findTaskWithPath(state.selectedId, state.tasks);
      if (found) {
        openSelectMenu(
          detailPrioTrigger,
          L().priorityDetail.map((label, idx) => ({
            value: String(idx),
            label,
            dotColor: PRIORITY_DOTS[idx],
          })),
          String(found.task.priority),
          (val) => {
            found.task.priority = Number(val) as PriorityNum;
            found.task.updatedAt = Date.now();
            schedulePersist();
            renderAll();
          },
        );
      }
      return;
    }

    const detailListTrigger = target.closest<HTMLElement>("#detailListBtn");
    if (detailListTrigger && state.selectedId) {
      const found = findTaskWithPath(state.selectedId, state.tasks);
      if (found) {
        openSelectMenu(
          detailListTrigger,
          state.lists.map((l) => ({ value: l.id, label: listDisplayName(l), dotColor: l.color })),
          found.task.listId,
          (val) => {
            found.task.listId = val;
            found.task.updatedAt = Date.now();
            schedulePersist();
            renderAll();
          },
        );
      }
      return;
    }

    const detailProjTrigger = target.closest<HTMLElement>("#detailProjectBtn");
    if (detailProjTrigger && state.selectedId) {
      const found = findTaskWithPath(state.selectedId, state.tasks);
      if (found) {
        openSelectMenu(
          detailProjTrigger,
          [
            { value: "", label: L().unassignedProject },
            ...state.projects.map((p) => ({ value: p.id, label: p.name })),
          ],
          found.task.projectId ?? "",
          (val) => {
            found.task.projectId = val || null;
            found.task.updatedAt = Date.now();
            schedulePersist();
            renderAll();
          },
        );
      }
      return;
    }

    const calRepeatTrigger = target.closest<HTMLElement>("#calRepeatBtn");
    if (calRepeatTrigger) {
      const cur = getDateTargetValue();
      const labels = L().repeatLabels;
      openSelectMenu(
        calRepeatTrigger,
        (Object.keys(labels) as RepeatRule[]).map((k) => ({ value: k, label: labels[k] })),
        cur.repeat,
        (val) => {
          applySchedulePatch({ repeat: val as RepeatRule });
        },
      );
      return;
    }

    // Undo toast button
    if (target.closest("#toastUndoBtn")) {
      undoLastDelete();
      return;
    }

    // Delete task from list row or subtask row
    const delTaskBtn = target.closest<HTMLElement>("[data-del-task]");
    if (delTaskBtn && delTaskBtn.dataset.delTask) {
      e.stopPropagation();
      requestDeleteTask(delTaskBtn.dataset.delTask);
      return;
    }

    // Delete custom list
    const delListEl = target.closest<HTMLElement>("[data-del-list]");
    if (delListEl) {
      e.stopPropagation();
      const listId = delListEl.dataset.delList ?? "";
      const list = state.lists.find((l) => l.id === listId);
      if (list && !list.builtin) {
        openConfirm(L().confirmDelListTitle, L().confirmDelListDesc(list.name), () => {
          state.lists = state.lists.filter((l) => l.id !== listId);
          state.tombstones[`list:${listId}`] = Date.now();
          for (const t of flattenTasks(state.tasks)) {
            if (t.listId === listId) {
              t.listId = "inbox";
              t.updatedAt = Date.now();
            }
          }
          if (state.activeNav === `list:${listId}`) state.activeNav = "all";
          if (state.qa.listId === listId) state.qa.listId = "inbox";
          schedulePersist();
          renderAll();
        });
      }
      return;
    }

    // Open inline new-list form
    if (target.closest("#openNewListBtn")) {
      state.addingList = !state.addingList;
      renderNav();
      if (state.addingList) {
        (document.getElementById("newListNameInput") as HTMLInputElement | null)?.focus();
      }
      return;
    }

    if (target.closest("#cycleListColorBtn")) {
      state.newListColorIdx = (state.newListColorIdx + 1) % LIST_COLOR_PALETTE.length;
      const btn = document.getElementById("cycleListColorBtn");
      if (btn) btn.style.background = LIST_COLOR_PALETTE[state.newListColorIdx];
      return;
    }

    // Nav selection
    const navBtn = target.closest<HTMLElement>("[data-nav]");
    if (navBtn && navBtn.dataset.nav) {
      state.activeNav = navBtn.dataset.nav;
      renderAll();
      return;
    }

    // Header view switcher (sidebar / medium)
    const viewSwTrigger = target.closest<HTMLElement>("#viewSwitcherBtn");
    if (
      viewSwTrigger &&
      document.documentElement.dataset.layout !== "wide" &&
      viewSwitcherOptions.length > 0
    ) {
      openSelectMenu(viewSwTrigger, viewSwitcherOptions, state.activeNav, (val) => {
        state.activeNav = val;
        renderAll();
      });
      return;
    }

    // Sync settings modal & actions
    if (target.closest("#syncStatusBtn")) {
      openSyncModal();
      return;
    }
    if (
      target.closest("#syncModalCloseBtn") ||
      target.closest("#syncCancelBtn") ||
      target === document.getElementById("syncModalMask")
    ) {
      closeSyncModal();
      return;
    }
    const syncModeBtn = target.closest<HTMLElement>("[data-sync-mode]");
    if (syncModeBtn && syncDraft) {
      readDraftInputsIntoSyncDraft();
      const m = syncModeBtn.dataset.syncMode;
      if (m === "local") {
        syncDraft.syncProvider = "local";
      } else if (m === "cloud" && syncDraft.syncProvider === "local") {
        syncDraft.syncProvider = "gdrive_oauth";
      }
      syncBusyMsg = "";
      renderSyncModal();
      return;
    }
    const syncSubBtn = target.closest<HTMLElement>("[data-sync-submode]");
    if (syncSubBtn && syncDraft) {
      readDraftInputsIntoSyncDraft();
      const sm = syncSubBtn.dataset.syncSubmode;
      if (sm === "gas" || sm === "gdrive_oauth") {
        syncDraft.syncProvider = sm;
        syncBusyMsg = "";
        renderSyncModal();
      }
      return;
    }
    if (target.closest("#toggleSyncAdvancedBtn")) {
      readDraftInputsIntoSyncDraft();
      showSyncAdvanced = !showSyncAdvanced;
      renderSyncModal();
      return;
    }
    if (target.closest("#syncGenTokenBtn") && syncDraft) {
      readDraftInputsIntoSyncDraft();
      const bytes = new Uint8Array(18);
      crypto.getRandomValues(bytes);
      syncDraft.gasSecretToken = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
      renderSyncModal();
      const tokInp = document.getElementById("syncGasTokenInput") as HTMLInputElement | null;
      if (tokInp) tokInp.type = "text";
      return;
    }
    if (target.closest("#toggleGasScriptBtn")) {
      readDraftInputsIntoSyncDraft();
      showGasScript = !showGasScript;
      renderSyncModal();
      return;
    }
    if (target.closest("#copyGasScriptBtn")) {
      readDraftInputsIntoSyncDraft();
      const token = syncDraft?.gasSecretToken.trim();
      const code = token
        ? GAS_SCRIPT_TEMPLATE.replace("REPLACE_WITH_YOUR_SECRET_TOKEN", token)
        : GAS_SCRIPT_TEMPLATE;
      void navigator.clipboard?.writeText(code).then(
        () => showToast(state.locale === "zh" ? "已复制服务端脚本" : "Script copied"),
        () => showToast(state.locale === "zh" ? "复制失败，请手动选中复制" : "Copy failed"),
      );
      return;
    }
    if (target.closest("#syncTestBtn") && syncDraft) {
      readDraftInputsIntoSyncDraft();
      const zh = state.locale === "zh";
      syncBusyMsg = zh ? "测试中…" : "Testing…";
      state.syncError = "";
      renderSyncModal();
      void window.mcode.plugin
        .request<{ ok: boolean; detail?: string }>("sync.test", syncDraft)
        .then((res: { ok: boolean; detail?: string }) => {
          syncBusyMsg = res?.ok ? (zh ? "连接正常" : "Connected") : zh ? "连接失败" : "Failed";
          state.syncError = "";
          renderSyncModal();
          showToast(zh ? "连接测试成功" : "Connection OK");
        })
        .catch((err: unknown) => {
          syncBusyMsg = "";
          state.syncError = err instanceof Error ? err.message : String(err);
          renderSyncModal();
        });
      return;
    }
    if (target.closest("#syncOAuthLoginBtn") && syncDraft) {
      readDraftInputsIntoSyncDraft();
      const zh = state.locale === "zh";
      if (!syncDraft.gdriveClientId.trim() && !hasBuiltinOAuthClient) {
        state.syncError = zh ? "请先填写 Google OAuth Client ID" : "Enter Google OAuth Client ID first";
        renderSyncModal();
        return;
      }
      syncBusyMsg = zh ? "等待浏览器授权…" : "Waiting for browser…";
      state.syncError = "";
      renderSyncModal();
      void (async () => {
        try {
          const res = await window.mcode.plugin.request<{ authUrl: string }>("oauth.start", {
            clientId: syncDraft.gdriveClientId,
            clientSecret: syncDraft.gdriveClientSecret,
            proxyUrl: syncDraft.syncProxyUrl,
          });
          if (res?.authUrl) {
            await window.mcode.host.call("shell.openExternal", { url: res.authUrl });
          }
        } catch (err) {
          syncBusyMsg = "";
          state.syncError = err instanceof Error ? err.message : String(err);
          renderSyncModal();
        }
      })();
      return;
    }
    if (target.closest("#syncOAuthLogoutBtn") && syncDraft) {
      readDraftInputsIntoSyncDraft();
      void window.mcode.plugin.request("oauth.logout").then(() => {
        if (syncDraft) {
          syncDraft.gdriveRefreshToken = "";
          syncDraft.gdriveAccountEmail = "";
        }
        state.syncCfg.gdriveRefreshToken = "";
        state.syncCfg.gdriveAccountEmail = "";
        syncBusyMsg = "";
        renderSyncModal();
        updateSyncStatusButton();
      });
      return;
    }
    if (target.closest("#syncNowBtn") && syncDraft) {
      readDraftInputsIntoSyncDraft();
      const snapshotCfg = { ...syncDraft };
      syncBusyMsg = "";
      void persistSyncConfig(snapshotCfg).then(() => runCloudSync(false));
      return;
    }
    if (target.closest("#syncSaveBtn") && syncDraft) {
      readDraftInputsIntoSyncDraft();
      const snapshotCfg = { ...syncDraft };
      const zh = state.locale === "zh";
      void persistSyncConfig(snapshotCfg).then(async () => {
        closeSyncModal();
        showToast(zh ? "同步配置已保存" : "Sync settings saved");
        if (snapshotCfg.syncProvider !== "local" && isSyncConfigured(snapshotCfg)) {
          await runCloudSync(false);
        }
      });
      return;
    }

    // Search toggle & clear
    if (target.closest("#toggleSearchBtn")) {
      if (state.searchOpen && !state.search.trim()) {
        setSearchOpen(false);
      } else {
        setSearchOpen(true, true);
      }
      return;
    }
    if (target.closest("#searchClearBtn")) {
      state.search = "";
      const inp = document.getElementById("searchInput") as HTMLInputElement | null;
      if (inp) inp.value = "";
      setSearchOpen(false);
      renderTaskList();
      return;
    }

    // Collapsible completed group
    if (target.closest("#toggleDoneGroupBtn")) {
      state.doneCollapsed = !state.doneCollapsed;
      renderTaskList();
      return;
    }

    // Sidebar filter strip overflow menu ("More")
    const stripMoreTrigger = target.closest<HTMLElement>("#filterStripMoreBtn");
    if (stripMoreTrigger && stripOverflowOptions.length > 0) {
      openSelectMenu(stripMoreTrigger, stripOverflowOptions, state.activeNav, (val) => {
        state.activeNav = val;
        renderAll();
      });
      return;
    }

    // View mode toggle (list / kanban)
    if (target.closest("#toggleViewModeBtn")) {
      state.viewMode = state.viewMode === "list" ? "kanban" : "list";
      document.getElementById("toggleViewModeBtn")?.classList.toggle("active", state.viewMode === "kanban");
      renderTaskList();
      return;
    }

    // Sort toggle (cycle manual -> date -> priority -> manual)
    if (target.closest("#sortBtn")) {
      const next: Record<SortMode, SortMode> = {
        manual: "date",
        date: "priority",
        priority: "manual",
      };
      state.sortBy = next[state.sortBy];
      schedulePersist();
      renderTaskList();
      const msg =
        state.sortBy === "manual"
          ? L().sortedManual
          : state.sortBy === "date"
            ? L().sortedByDate
            : L().sortedByPriority;
      showToast(msg);
      return;
    }

    // Expand/collapse task node
    const expBtn = target.closest<HTMLElement>("[data-toggle-expand]");
    if (expBtn && expBtn.dataset.toggleExpand) {
      e.stopPropagation();
      const id = expBtn.dataset.toggleExpand;
      if (state.expandedIds.has(id)) state.expandedIds.delete(id);
      else state.expandedIds.add(id);
      renderTaskList();
      return;
    }

    // Toggle done
    const doneBtn = target.closest<HTMLElement>("[data-toggle-done]");
    if (doneBtn && doneBtn.dataset.toggleDone) {
      e.stopPropagation();
      toggleTaskDone(doneBtn.dataset.toggleDone);
      return;
    }

    // Open inline subtask composer in list tree
    const openSubBtn = target.closest<HTMLElement>("[data-open-inline-sub]");
    if (openSubBtn && openSubBtn.dataset.openInlineSub) {
      e.stopPropagation();
      const parentId = openSubBtn.dataset.openInlineSub;
      state.inlineSubParentId = parentId;
      state.expandedIds.add(parentId);
      renderTaskList();
      (document.getElementById("inlineSubInput") as HTMLInputElement | null)?.focus();
      return;
    }

    // Commit inline subtask composer
    const commitSubBtn = target.closest<HTMLElement>("[data-commit-inline-sub]");
    if (commitSubBtn && commitSubBtn.dataset.commitInlineSub) {
      e.stopPropagation();
      const input = document.getElementById("inlineSubInput") as HTMLInputElement | null;
      const parentId = commitSubBtn.dataset.commitInlineSub;
      if (input && input.value.trim()) {
        addSubtaskTo(parentId, input.value);
        state.inlineSubParentId = null;
        renderTaskList();
      }
      return;
    }

    // Add child subtask from detail tree row
    const detailSubChild = target.closest<HTMLElement>("[data-detail-sub-child]");
    if (detailSubChild && detailSubChild.dataset.detailSubChild) {
      e.stopPropagation();
      state.selectedId = detailSubChild.dataset.detailSubChild;
      state.expandedIds.add(state.selectedId);
      renderAll();
      (document.getElementById("detailNewSubInput") as HTMLInputElement | null)?.focus();
      return;
    }

    // Select task
    const selEl = target.closest<HTMLElement>("[data-select]");
    if (selEl && selEl.dataset.select) {
      state.selectedId = selEl.dataset.select;
      state.addingTag = false;
      renderTaskList();
      renderDetail();
      if (document.documentElement.dataset.layout === "sidebar") {
        document.getElementById("detailCol")?.classList.add("mobile-open");
      }
      return;
    }

    // Sidebar back button
    if (target.closest("#detailBackBtn")) {
      document.getElementById("detailCol")?.classList.remove("mobile-open");
      return;
    }

    // Quick-Add date & priority & submit
    if (target.closest("#qaDateBtn")) {
      openDatePopover(target.closest("#qaDateBtn") as HTMLElement, { mode: "qa" });
      return;
    }
    if (target.closest("#qaPriorityBtn")) {
      state.qa.priority = (((state.qa.priority + 1) % 4) as PriorityNum);
      updateQuickAddBadges();
      return;
    }
    if (target.closest("#qaSubmitBtn")) {
      submitQuickAdd();
      return;
    }

    // Detail date trigger
    if (target.closest("#detailDateBtn") && state.selectedId) {
      openDatePopover(target.closest("#detailDateBtn") as HTMLElement, {
        mode: "task",
        taskId: state.selectedId,
      });
      return;
    }

    // Date popover controls
    if (target.closest("#popoverBackdrop") || target.closest("#calDoneBtn")) {
      closeDatePopover();
      return;
    }
    const modeBtn = target.closest<HTMLElement>("[data-picker-mode]");
    if (modeBtn && (modeBtn.dataset.pickerMode === "single" || modeBtn.dataset.pickerMode === "range")) {
      pickerMode = modeBtn.dataset.pickerMode;
      const cur = getDateTargetValue();
      if (pickerMode === "single") {
        applySchedulePatch({
          startDate: "",
          startTime: "",
          dueDate: cur.dueDate || cur.startDate,
        });
      } else {
        const base = cur.startDate || cur.dueDate || todayYMD();
        const end = cur.dueDate && cur.dueDate >= base ? cur.dueDate : addDaysYMD(base, 1);
        activeEndpoint = "start";
        applySchedulePatch({ startDate: base, dueDate: end });
      }
      return;
    }
    const epBtn = target.closest<HTMLElement>("[data-ep]");
    if (epBtn && (epBtn.dataset.ep === "start" || epBtn.dataset.ep === "end")) {
      activeEndpoint = epBtn.dataset.ep;
      renderDatePopover();
      return;
    }
    if (target.closest("[data-qr-clear]")) {
      applySchedulePatch({ startDate: "", startTime: "", dueDate: "", dueTime: "", repeat: "none" });
      return;
    }
    const qrBtn = target.closest<HTMLElement>("[data-qr-start]");
    if (qrBtn) {
      applySchedulePatch({
        startDate: qrBtn.dataset.qrStart ?? "",
        dueDate: qrBtn.dataset.qrEnd ?? "",
      });
      return;
    }
    const qdBtn = target.closest<HTMLElement>("[data-qd]");
    if (qdBtn) {
      applySchedulePatch({ startDate: "", startTime: "", dueDate: qdBtn.dataset.qd ?? "" });
      return;
    }
    const pickDateBtn = target.closest<HTMLElement>("[data-pick-date]");
    if (pickDateBtn && pickDateBtn.dataset.pickDate) {
      handleCalendarDayPick(pickDateBtn.dataset.pickDate);
      return;
    }
    if (target.closest("#calPrev")) {
      calMonth--;
      if (calMonth < 0) {
        calMonth = 11;
        calYear--;
      }
      renderDatePopover();
      return;
    }
    if (target.closest("#calNext")) {
      calMonth++;
      if (calMonth > 11) {
        calMonth = 0;
        calYear++;
      }
      renderDatePopover();
      return;
    }

    // Notes mode toggle
    const nmBtn = target.closest<HTMLElement>("[data-notes-mode]");
    if (nmBtn && (nmBtn.dataset.notesMode === "preview" || nmBtn.dataset.notesMode === "edit")) {
      state.notesMode = nmBtn.dataset.notesMode;
      renderDetail();
      if (state.notesMode === "edit") {
        (document.getElementById("detailNotesInput") as HTMLTextAreaElement | null)?.focus();
      }
      return;
    }

    // Markdown toolbar insert
    const mdIns = target.closest<HTMLElement>("[data-md-insert]");
    if (mdIns && mdIns.dataset.mdInsert) {
      const ta = document.getElementById("detailNotesInput") as HTMLTextAreaElement | null;
      if (ta) {
        const start = ta.selectionStart;
        const end = ta.selectionEnd;
        const ins = mdIns.dataset.mdInsert;
        ta.value = ta.value.slice(0, start) + ins + ta.value.slice(end);
        ta.selectionStart = ta.selectionEnd = start + ins.length;
        ta.focus();
        ta.dispatchEvent(new Event("input", { bubbles: true }));
      }
      return;
    }

    // Fullscreen reader modal
    if (target.closest("#openReaderBtn") || target.closest("#expandNotesBtn")) {
      openReaderModal();
      return;
    }
    if (target.closest("#readerCloseBtn") || target === document.getElementById("readerModalMask")) {
      document.getElementById("readerModalMask")?.classList.remove("open");
      renderAll();
      return;
    }
    const rMode = target.closest<HTMLElement>("[data-rmode]");
    if (rMode && rMode.dataset.rmode) {
      document.querySelectorAll<HTMLElement>("[data-rmode]").forEach((b) => {
        b.classList.toggle("active", b === rMode);
      });
      const previewOnly = rMode.dataset.rmode === "preview";
      const editPane = document.getElementById("readerEditPane");
      if (editPane) editPane.style.display = previewOnly ? "none" : "flex";
      document.getElementById("readerSplit")?.classList.toggle("preview-only", previewOnly);
      return;
    }

    // Image upload triggers
    if (target.closest("#uploadImgBtn") || target.closest("#uploadImgBtnEmpty")) {
      (document.getElementById("hiddenFileInput") as HTMLInputElement | null)?.click();
      return;
    }

    // Delete single image
    const delImgBtn = target.closest<HTMLElement>("[data-del-img]");
    if (delImgBtn && delImgBtn.dataset.delImg) {
      e.stopPropagation();
      const imgId = delImgBtn.dataset.delImg;
      const found = state.selectedId ? findTaskWithPath(state.selectedId, state.tasks) : null;
      if (found) {
        found.task.images = found.task.images.filter((im) => im.id !== imgId);
        found.task.updatedAt = Date.now();
        revokeImageUrl(imgId);
        void deleteImageBlob(imgId);
        schedulePersist();
        renderAll();
        showToast(L().toastImgRemoved);
      }
      return;
    }

    // Open lightbox
    const lbCard = target.closest<HTMLElement>("[data-open-lb]");
    if (lbCard && lbCard.dataset.openLb) {
      void openLightbox(Number(lbCard.dataset.openLb));
      return;
    }
    if (target.closest("#lbPrev")) {
      void openLightbox(lbIndex - 1);
      return;
    }
    if (target.closest("#lbNext")) {
      void openLightbox(lbIndex + 1);
      return;
    }
    if (target.closest("#lbZoomIn")) {
      lbZoom = Math.min(3, lbZoom + 0.25);
      const imgEl = document.getElementById("lightboxImg");
      if (imgEl) imgEl.style.transform = `scale(${lbZoom})`;
      return;
    }
    if (target.closest("#lbZoomOut")) {
      lbZoom = Math.max(0.5, lbZoom - 0.25);
      const imgEl = document.getElementById("lightboxImg");
      if (imgEl) imgEl.style.transform = `scale(${lbZoom})`;
      return;
    }
    if (target.closest("#lbClose") || target === document.getElementById("lightboxMask")) {
      document.getElementById("lightboxMask")?.classList.remove("open");
      return;
    }

    // Add/remove tag
    if (target.closest("#addTagBtn")) {
      state.addingTag = true;
      renderDetail();
      (document.getElementById("inlineTagInput") as HTMLInputElement | null)?.focus();
      return;
    }
    const rmTagBtn = target.closest<HTMLElement>("[data-remove-tag]");
    if (rmTagBtn && rmTagBtn.dataset.removeTag) {
      const tg = rmTagBtn.dataset.removeTag;
      const found = state.selectedId ? findTaskWithPath(state.selectedId, state.tasks) : null;
      if (found) {
        found.task.tags = found.task.tags.filter((x) => x !== tg);
        found.task.updatedAt = Date.now();
        schedulePersist();
        renderAll();
      }
      return;
    }

    // Add subtask inside detail
    if (target.closest("#detailNewSubBtn") && state.selectedId) {
      const input = document.getElementById("detailNewSubInput") as HTMLInputElement | null;
      if (input && input.value.trim()) {
        addSubtaskTo(state.selectedId, input.value);
        (document.getElementById("detailNewSubInput") as HTMLInputElement | null)?.focus();
      }
      return;
    }

    // Delete current task from detail topbar
    if (target.closest("#detailDeleteBtn") && state.selectedId) {
      requestDeleteTask(state.selectedId);
      return;
    }

    // Confirm dialog actions
    if (target.closest("#confirmCancelBtn") || target === document.getElementById("confirmMask")) {
      closeConfirm();
      return;
    }
    if (target.closest("#confirmOkBtn")) {
      const fn = pendingConfirmAction;
      closeConfirm();
      fn?.();
      return;
    }
  });

  // Double-click notes preview to enter edit mode
  document.addEventListener("dblclick", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("#detailNotesPreview")) {
      state.notesMode = "edit";
      renderDetail();
      (document.getElementById("detailNotesInput") as HTMLTextAreaElement | null)?.focus();
    }
  });

  // Live text inputs
  document.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement | HTMLTextAreaElement;
    if (el.id === "searchInput") {
      state.search = el.value;
      renderTaskList();
    } else if (el.id === "qaTitle") {
      syncQuickAddExpanded();
    } else if (el.id === "detailTitleInput" && state.selectedId) {
      const found = findTaskWithPath(state.selectedId, state.tasks);
      if (found) {
        found.task.title = el.value;
        found.task.updatedAt = Date.now();
        el.style.height = "auto";
        el.style.height = `${el.scrollHeight}px`;
        schedulePersist();
        renderTaskList();
      }
    } else if (el.id === "detailNotesInput" && state.selectedId) {
      const found = findTaskWithPath(state.selectedId, state.tasks);
      if (found) {
        found.task.notes = el.value;
        found.task.updatedAt = Date.now();
        const cc = document.getElementById("notesCharCount");
        if (cc) cc.textContent = L().charsCount(el.value.length);
        schedulePersist();
      }
    } else if (el.id === "readerTextarea" && state.selectedId) {
      const found = findTaskWithPath(state.selectedId, state.tasks);
      if (found) {
        found.task.notes = el.value;
        found.task.updatedAt = Date.now();
        const prev = document.getElementById("readerPreview");
        if (prev) prev.innerHTML = renderMarkdown(el.value, L().notesEmpty);
        schedulePersist();
      }
    } else if (el.id === "calStartTimeInput") {
      applySchedulePatch({ startTime: el.value });
    } else if (el.id === "calTimeInput") {
      applySchedulePatch({ dueTime: el.value });
    }
  });

  // File input changes
  document.addEventListener("change", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.id === "hiddenFileInput") {
      const files = el.files;
      if (files && files.length > 0) {
        void addImagesToSelectedTask(files);
      }
      el.value = "";
    }
  });

  // Keyboard shortcuts
  document.addEventListener("keydown", (e) => {
    const el = e.target as HTMLInputElement;
    if (e.key === "/" && !["INPUT", "TEXTAREA"].includes((e.target as HTMLElement)?.tagName)) {
      e.preventDefault();
      setSearchOpen(true, true);
      return;
    }
    if (e.key === "Enter" && el.id === "qaTitle") {
      e.preventDefault();
      submitQuickAdd();
    } else if (e.key === "Enter" && el.id === "detailNewSubInput" && state.selectedId) {
      e.preventDefault();
      if (el.value.trim()) {
        addSubtaskTo(state.selectedId, el.value);
        (document.getElementById("detailNewSubInput") as HTMLInputElement | null)?.focus();
      }
    } else if (e.key === "Enter" && el.id === "inlineSubInput") {
      e.preventDefault();
      const parentId = el.dataset.parentId;
      if (parentId && el.value.trim()) {
        addSubtaskTo(parentId, el.value);
        state.inlineSubParentId = null;
        renderTaskList();
      }
    } else if (e.key === "Enter" && el.id === "inlineTagInput" && state.selectedId) {
      e.preventDefault();
      const tg = el.value.trim().replace(/^#+/, "");
      const found = findTaskWithPath(state.selectedId, state.tasks);
      if (tg && found) {
        found.task.tags = Array.from(new Set([...found.task.tags, tg]));
        found.task.updatedAt = Date.now();
        schedulePersist();
      }
      state.addingTag = false;
      renderAll();
    } else if (e.key === "Enter" && el.id === "newListNameInput") {
      e.preventDefault();
      const name = el.value.trim();
      if (name) {
        const newList: TodoList = {
          id: uid("list"),
          name,
          color: LIST_COLOR_PALETTE[state.newListColorIdx],
        };
        state.lists.push(newList);
        state.activeNav = `list:${newList.id}`;
        state.addingList = false;
        schedulePersist();
        renderAll();
        showToast(L().toastListCreated);
      }
    } else if (e.key === "Escape") {
      if (state.inlineSubParentId) {
        state.inlineSubParentId = null;
        renderTaskList();
      }
      if (state.addingTag) {
        state.addingTag = false;
        renderDetail();
      }
      if (state.addingList) {
        state.addingList = false;
        renderNav();
      }
      if (el.id === "searchInput" || (state.searchOpen && !state.search.trim())) {
        state.search = "";
        const sinp = document.getElementById("searchInput") as HTMLInputElement | null;
        if (sinp) sinp.value = "";
        setSearchOpen(false);
        renderTaskList();
      }
      closeSelectMenu();
      closeDatePopover();
      closeConfirm();
      closeSyncModal();
      document.getElementById("lightboxMask")?.classList.remove("open");
      document.getElementById("readerModalMask")?.classList.remove("open");
    }
  });

  // ── Task Drag & Drop (List reorder + Kanban priority & reorder) ──
  let draggingTaskId: string | null = null;
  let lastDropEl: HTMLElement | null = null;
  let lastDropPos: "before" | "after" = "after";
  let lastKanbanCol: HTMLElement | null = null;

  function clearDragVisuals(): void {
    document.querySelectorAll(".is-dragging").forEach((el) => el.classList.remove("is-dragging"));
    if (lastDropEl) {
      lastDropEl.classList.remove("drop-before", "drop-after");
      lastDropEl = null;
    }
    if (lastKanbanCol) {
      lastKanbanCol.classList.remove("drag-over");
      lastKanbanCol = null;
    }
  }

  /** Lock current visible top-level order into `state.tasks` before manual reorder. */
  function materializeCurrentVisibleOrder(): void {
    if (state.sortBy === "manual") return;
    const visible = getFilteredTopTasks();
    const visibleSet = new Set(visible.map((t) => t.id));
    const orderedQueue = [...visible];
    state.tasks = state.tasks.map((t) => (visibleSet.has(t.id) ? (orderedQueue.shift() ?? t) : t));
    state.sortBy = "manual";
  }

  function reorderTaskRelativeTo(dragId: string, targetId: string, pos: "before" | "after"): void {
    if (dragId === targetId) return;
    const dragFound = findTaskWithPath(dragId, state.tasks);
    const targetFound = findTaskWithPath(targetId, state.tasks);
    if (!dragFound || !targetFound) return;
    if (isDescendantTask(dragFound.task, targetId)) return;

    const isTopLevelMove =
      dragFound.parentList === state.tasks && targetFound.parentList === state.tasks;
    if (isTopLevelMove) {
      materializeCurrentVisibleOrder();
    }

    const freshDrag = findTaskWithPath(dragId, state.tasks);
    const freshTarget = findTaskWithPath(targetId, state.tasks);
    if (!freshDrag || !freshTarget) return;

    const fromIdx = freshDrag.parentList.findIndex((x) => x.id === dragId);
    if (fromIdx < 0) return;
    const [moved] = freshDrag.parentList.splice(fromIdx, 1);

    const toIdx = freshTarget.parentList.findIndex((x) => x.id === targetId);
    if (toIdx < 0) {
      freshTarget.parentList.push(moved);
    } else {
      freshTarget.parentList.splice(pos === "before" ? toIdx : toIdx + 1, 0, moved);
    }
    moved.updatedAt = Date.now();
    schedulePersist();
    renderAll();
  }

  document.addEventListener("dragstart", (e) => {
    const rawTarget = e.target as HTMLElement;
    if (rawTarget.closest("input, textarea, button")) {
      e.preventDefault();
      return;
    }
    const dragEl = rawTarget.closest<HTMLElement>("[data-drag-task]");
    if (!dragEl || !dragEl.dataset.dragTask) return;
    draggingTaskId = dragEl.dataset.dragTask;
    dragEl.classList.add("is-dragging");
    if (e.dataTransfer) {
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", draggingTaskId);
    }
  });

  document.addEventListener("dragend", () => {
    draggingTaskId = null;
    clearDragVisuals();
  });

  // Drag & drop: task reordering / kanban priority OR image upload
  document.addEventListener("dragover", (e) => {
    const target = e.target as HTMLElement;

    if (draggingTaskId) {
      const kanbanCard = target.closest<HTMLElement>(".kanban-card[data-drag-task]");
      const kanbanCol = target.closest<HTMLElement>(".kanban-col[data-kanban-col-prio]");
      const taskRow = target.closest<HTMLElement>(".task-row[data-drag-task]");

      if (kanbanCol) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        if (lastKanbanCol && lastKanbanCol !== kanbanCol) lastKanbanCol.classList.remove("drag-over");
        kanbanCol.classList.add("drag-over");
        lastKanbanCol = kanbanCol;

        if (kanbanCard && kanbanCard.dataset.dragTask !== draggingTaskId) {
          const rect = kanbanCard.getBoundingClientRect();
          const pos: "before" | "after" = e.clientY < rect.top + rect.height / 2 ? "before" : "after";
          if (lastDropEl && lastDropEl !== kanbanCard) {
            lastDropEl.classList.remove("drop-before", "drop-after");
          }
          kanbanCard.classList.toggle("drop-before", pos === "before");
          kanbanCard.classList.toggle("drop-after", pos === "after");
          lastDropEl = kanbanCard;
          lastDropPos = pos;
        } else if (lastDropEl) {
          lastDropEl.classList.remove("drop-before", "drop-after");
          lastDropEl = null;
        }
        return;
      }

      if (taskRow && taskRow.dataset.dragTask && taskRow.dataset.dragTask !== draggingTaskId) {
        e.preventDefault();
        if (e.dataTransfer) e.dataTransfer.dropEffect = "move";
        const rect = taskRow.getBoundingClientRect();
        const pos: "before" | "after" = e.clientY < rect.top + rect.height / 2 ? "before" : "after";
        if (lastDropEl && lastDropEl !== taskRow) {
          lastDropEl.classList.remove("drop-before", "drop-after");
        }
        taskRow.classList.toggle("drop-before", pos === "before");
        taskRow.classList.toggle("drop-after", pos === "after");
        lastDropEl = taskRow;
        lastDropPos = pos;
        return;
      }
      return;
    }

    // External image file drop onto gallery
    const dz = target.closest("#imgDropzone");
    if (dz) {
      e.preventDefault();
      dz.classList.add("dragover");
    }
  });

  document.addEventListener("dragleave", (e) => {
    const target = e.target as HTMLElement;
    const dz = target.closest("#imgDropzone");
    if (dz && !dz.contains(e.relatedTarget as Node | null)) {
      dz.classList.remove("dragover");
    }
    const col = target.closest<HTMLElement>(".kanban-col[data-kanban-col-prio]");
    if (col && !col.contains(e.relatedTarget as Node | null)) {
      col.classList.remove("drag-over");
      if (lastKanbanCol === col) lastKanbanCol = null;
    }
  });

  document.addEventListener("drop", (e) => {
    const target = e.target as HTMLElement;

    if (draggingTaskId) {
      e.preventDefault();
      const dragId = draggingTaskId;
      const dropPos = lastDropPos;
      const kanbanCard = target.closest<HTMLElement>(".kanban-card[data-drag-task]");
      const kanbanCol = target.closest<HTMLElement>(".kanban-col[data-kanban-col-prio]");
      const taskRow = target.closest<HTMLElement>(".task-row[data-drag-task]");

      draggingTaskId = null;
      clearDragVisuals();

      if (kanbanCol) {
        const targetPrio = Number(kanbanCol.dataset.kanbanColPrio) as PriorityNum;
        const found = findTaskWithPath(dragId, state.tasks);
        if (found) {
          const prevPrio = found.task.priority;
          const effectivePrev = prevPrio >= 2 ? 2 : prevPrio;
          if (effectivePrev !== targetPrio) {
            found.task.priority = targetPrio;
            found.task.updatedAt = Date.now();
          }
          if (kanbanCard && kanbanCard.dataset.dragTask && kanbanCard.dataset.dragTask !== dragId) {
            reorderTaskRelativeTo(dragId, kanbanCard.dataset.dragTask, dropPos);
          } else {
            schedulePersist();
            renderAll();
          }
          if (effectivePrev !== targetPrio) {
            showToast(L().movedToPrio(L().priorityDetail[targetPrio]));
          }
        }
        return;
      }

      if (taskRow && taskRow.dataset.dragTask && taskRow.dataset.dragTask !== dragId) {
        reorderTaskRelativeTo(dragId, taskRow.dataset.dragTask, dropPos);
      }
      return;
    }

    const dz = target.closest("#imgDropzone");
    if (dz) {
      e.preventDefault();
      dz.classList.remove("dragover");
      if (e.dataTransfer?.files?.length) {
        void addImagesToSelectedTask(e.dataTransfer.files);
      }
    }
  });

  // Ctrl+V paste images anywhere when a task is selected
  document.addEventListener("paste", (e) => {
    if (!state.selectedId) return;
    const files = e.clipboardData?.files;
    if (files && files.length > 0 && Array.from(files).some((f) => f.type.startsWith("image/"))) {
      e.preventDefault();
      void addImagesToSelectedTask(files);
    }
  });

  // ── Column Resizers (Nav ↔ List ↔ Detail) ──
  let activeResize: {
    kind: "nav" | "detail";
    el: HTMLElement;
    startX: number;
    startWidth: number;
  } | null = null;

  const startPaneResize = (kind: "nav" | "detail", el: HTMLElement, e: PointerEvent) => {
    if (e.button !== 0) return;
    const layout = document.documentElement.dataset.layout;
    if (layout === "sidebar" || (kind === "nav" && layout !== "wide")) return;
    e.preventDefault();
    const eff = getEffectivePanelWidths();
    activeResize = {
      kind,
      el,
      startX: e.clientX,
      startWidth: kind === "nav" ? eff.nav : eff.detail,
    };
    el.classList.add("dragging");
    document.body.classList.add("is-resizing");
    try {
      el.setPointerCapture(e.pointerId);
    } catch {
      // ignore if synthetic event
    }
  };

  document.getElementById("resizerNav")?.addEventListener("pointerdown", (e) => {
    startPaneResize("nav", e.currentTarget as HTMLElement, e);
  });
  document.getElementById("resizerDetail")?.addEventListener("pointerdown", (e) => {
    startPaneResize("detail", e.currentTarget as HTMLElement, e);
  });

  document.getElementById("resizerNav")?.addEventListener("dblclick", () => {
    state.panelWidths.nav = PANEL_BOUNDS.navDefault;
    applyPanelWidths();
    savePanelWidths(state.panelWidths);
    schedulePersist();
  });
  document.getElementById("resizerDetail")?.addEventListener("dblclick", () => {
    state.panelWidths.detail = PANEL_BOUNDS.detailDefault;
    applyPanelWidths();
    savePanelWidths(state.panelWidths);
    schedulePersist();
    fitSidebarFilterStrip();
  });

  window.addEventListener("pointermove", (e) => {
    if (!activeResize) return;
    const shell = document.getElementById("appShell");
    const shellW = shell?.clientWidth || window.innerWidth;
    const layout = document.documentElement.dataset.layout;
    const dx = e.clientX - activeResize.startX;

    if (activeResize.kind === "nav") {
      const eff = getEffectivePanelWidths();
      const maxNav = Math.max(
        PANEL_BOUNDS.navMin,
        Math.min(PANEL_BOUNDS.navMax, shellW - eff.detail - PANEL_BOUNDS.listMin),
      );
      state.panelWidths.nav = clampNum(activeResize.startWidth + dx, PANEL_BOUNDS.navMin, maxNav);
    } else {
      const navW = layout === "wide" ? getEffectivePanelWidths().nav : 0;
      const maxDetail = Math.max(
        PANEL_BOUNDS.detailMin,
        Math.min(PANEL_BOUNDS.detailMax, shellW - navW - PANEL_BOUNDS.listMin),
      );
      state.panelWidths.detail = clampNum(
        activeResize.startWidth - dx,
        PANEL_BOUNDS.detailMin,
        maxDetail,
      );
    }

    applyPanelWidths();
    if (layout === "medium") fitSidebarFilterStrip();
  });

  const endPaneResize = () => {
    if (!activeResize) return;
    activeResize.el.classList.remove("dragging");
    document.body.classList.remove("is-resizing");
    activeResize = null;
    savePanelWidths(state.panelWidths);
    schedulePersist();
  };
  window.addEventListener("pointerup", endPaneResize);
  window.addEventListener("pointercancel", endPaneResize);

  window.addEventListener("resize", updateResponsiveLayout);
  window.addEventListener("focus", () => {
    if (!state.syncCfg.syncAuto || !isSyncConfigured()) return;
    if (Date.now() - lastFocusSyncAt < 20_000) return;
    lastFocusSyncAt = Date.now();
    void runCloudSync(true);
  });

  const stripEl = document.getElementById("sidebarFilterStrip");
  if (stripEl && typeof ResizeObserver !== "undefined") {
    const ro = new ResizeObserver(() => fitSidebarFilterStrip());
    ro.observe(stripEl);
  }
}

/* ── Boot ── */

async function boot(): Promise<void> {
  bindEvents();

  const urlPlacement = new URLSearchParams(window.location.search).get("placement");
  if (urlPlacement === "mainTab" || urlPlacement === "sidebar") {
    state.placement = urlPlacement;
  }
  updateResponsiveLayout();

  try {
    const ctx = await window.mcode.host.call<{
      locale?: "zh" | "en";
      colorScheme?: "light" | "dark";
      placement?: "sidebar" | "mainTab";
    }>("app.readContext");
    if (ctx.locale === "en" || ctx.locale === "zh") state.locale = ctx.locale;
    if (ctx.colorScheme === "light" || ctx.colorScheme === "dark") applyTheme(ctx.colorScheme);
    if (ctx.placement === "mainTab" || ctx.placement === "sidebar") state.placement = ctx.placement;
  } catch (err) {
    window.mcode.log.warn(`app.readContext failed: ${String(err)}`);
  }

  try {
    const settings = await window.mcode.settings.get<{
      defaultPriority?: "high" | "medium" | "low";
      showCompleted?: boolean;
      syncProvider?: SyncProvider;
      syncAuto?: boolean;
      syncProxyUrl?: string;
      gasEndpointUrl?: string;
      gasSecretToken?: string;
      gdriveClientId?: string;
      gdriveClientSecret?: string;
      gdriveRefreshToken?: string;
      gdriveAccountEmail?: string;
    }>();
    if (settings.defaultPriority === "high") state.qa.priority = 0;
    else if (settings.defaultPriority === "low") state.qa.priority = 2;
    else state.qa.priority = 1;
    if (typeof settings.showCompleted === "boolean") state.showCompleted = settings.showCompleted;

    if (
      settings.syncProvider === "local" ||
      settings.syncProvider === "gas" ||
      settings.syncProvider === "gdrive_oauth"
    ) {
      state.syncCfg.syncProvider = settings.syncProvider;
    }
    if (typeof settings.syncAuto === "boolean") state.syncCfg.syncAuto = settings.syncAuto;
    if (typeof settings.syncProxyUrl === "string") state.syncCfg.syncProxyUrl = settings.syncProxyUrl;
    if (typeof settings.gasEndpointUrl === "string") state.syncCfg.gasEndpointUrl = settings.gasEndpointUrl;
    if (typeof settings.gasSecretToken === "string") state.syncCfg.gasSecretToken = settings.gasSecretToken;
    if (typeof settings.gdriveClientId === "string") state.syncCfg.gdriveClientId = settings.gdriveClientId;
    if (typeof settings.gdriveClientSecret === "string") state.syncCfg.gdriveClientSecret = settings.gdriveClientSecret;
    if (typeof settings.gdriveRefreshToken === "string") state.syncCfg.gdriveRefreshToken = settings.gdriveRefreshToken;
    if (typeof settings.gdriveAccountEmail === "string") state.syncCfg.gdriveAccountEmail = settings.gdriveAccountEmail;
  } catch {
    // defaults apply
  }

  try {
    const projects = await window.mcode.host.call<ProjectRef[]>("projects.list");
    if (Array.isArray(projects)) state.projects = projects;
  } catch {
    // optional
  }

  const snap = await loadSnapshot();
  if (snap && Array.isArray(snap.tasks)) {
    state.tasks = normalizeTaskTree(snap.tasks);
    if (Array.isArray(snap.lists) && snap.lists.length > 0) {
      state.lists = snap.lists;
    }
    if (snap.sortBy === "manual" || snap.sortBy === "date" || snap.sortBy === "priority") {
      state.sortBy = snap.sortBy;
    }
    if (snap.panelWidths) {
      state.panelWidths = normalizePanelWidths(snap.panelWidths);
    }
    if (snap.tombstones && typeof snap.tombstones === "object") {
      state.tombstones = snap.tombstones;
    }
    if (typeof snap.lastSyncedAt === "number") {
      state.lastSyncedAt = snap.lastSyncedAt;
    }
  } else {
    const migrated = await migrateLegacyV1Tasks();
    if (migrated.length > 0) {
      state.tasks = migrated;
      await persistNow();
    }
  }

  if (!snap?.panelWidths) {
    try {
      const kvWidths = await window.mcode.storage.get<PanelWidths>(PANEL_WIDTH_KV_KEY);
      if (kvWidths && (typeof kvWidths.nav === "number" || typeof kvWidths.detail === "number")) {
        state.panelWidths = normalizePanelWidths(kvWidths);
      }
    } catch {
      // ignore optional KV fallback
    }
  }
  applyPanelWidths();

  if (state.tasks.length > 0 && document.documentElement.dataset.layout !== "sidebar") {
    state.selectedId = state.tasks[0].id;
  }

  const allImgIds = collectAllImageIds(state.tasks);
  void Promise.all(allImgIds.slice(0, 24).map((id) => resolveImageUrl(id))).then(() => {
    hydrateVisibleImages();
  });

  window.mcode.on("theme.changed", (p: { colorScheme?: "light" | "dark" }) => {
    if (p?.colorScheme === "light" || p?.colorScheme === "dark") {
      applyTheme(p.colorScheme);
    }
  });
  window.mcode.on("project.changed", (p: { projects?: ProjectRef[] }) => {
    if (Array.isArray(p?.projects)) {
      state.projects = p.projects;
      renderAll();
    }
  });
  window.mcode.on("worker.event", (msg: { event?: string; payload?: unknown }) => {
    if (msg?.event === "oauth.completed") {
      const p = (msg.payload ?? {}) as { ok?: boolean; email?: string; error?: string };
      const zh = state.locale === "zh";
      syncBusyMsg = "";
      if (p.ok) {
        void window.mcode.settings
          .get<{ gdriveRefreshToken?: string; gdriveAccountEmail?: string }>()
          .then((s: { gdriveRefreshToken?: string; gdriveAccountEmail?: string }) => {
            state.syncCfg.syncProvider = "gdrive_oauth";
            state.syncCfg.gdriveRefreshToken = s.gdriveRefreshToken ?? "";
            state.syncCfg.gdriveAccountEmail = s.gdriveAccountEmail ?? p.email ?? "";
            if (syncDraft) {
              syncDraft.syncProvider = "gdrive_oauth";
              syncDraft.gdriveRefreshToken = state.syncCfg.gdriveRefreshToken;
              syncDraft.gdriveAccountEmail = state.syncCfg.gdriveAccountEmail;
            }
            state.syncError = "";
            state.syncPhase = "idle";
            updateSyncStatusButton();
            if (document.getElementById("syncModalMask")?.classList.contains("open")) {
              renderSyncModal();
            }
            showToast(zh ? "Google Drive 授权成功" : "Google Drive connected");
            void runCloudSync(false);
          });
      } else {
        state.syncError = p.error || (zh ? "Google 授权失败" : "Google OAuth failed");
        if (document.getElementById("syncModalMask")?.classList.contains("open")) {
          renderSyncModal();
        }
      }
    }
  });

  if (SYNC_UI_ENABLED) {
    try {
      const wst = await window.mcode.plugin.request<{ hasBuiltinClient?: boolean }>("sync.status");
      hasBuiltinOAuthClient = Boolean(wst?.hasBuiltinClient);
    } catch {
      // ignore if worker unavailable
    }
  }

  renderAll();
  updateSyncStatusButton();
  if (state.syncCfg.syncAuto && isSyncConfigured()) {
    lastFocusSyncAt = Date.now();
    void runCloudSync(true);
  }
}

void boot();
