/// <reference path="../schemas/plugin-types.d.ts" />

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
  getReferencedImageIds,
  getTaskStatus,
  hasAnySchedule,
  isActiveToday,
  isActiveWithin7Days,
  isDescendantTask,
  isInProgress,
  isOverdue,
  LIST_COLOR_PALETTE,
  listStoredImageIds,
  loadSnapshot,
  mergeRemotePayloads,
  migrateLegacyV1Tasks,
  nextTaskStatus,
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
  type TaskStatus,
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
  eye: `<svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`,
  eyeOff: `<svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>`,
  link: `<svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>`,
  navToday: `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6L17 7M7 17l-1.4 1.4"/></svg>`,
  navInProgress: `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="7.5"/><path d="M12 4.5a7.5 7.5 0 0 1 0 15V4.5z" fill="currentColor" opacity="0.38"/></svg>`,
  navNext7: `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><rect x="4" y="5" width="16" height="15" rx="3"/><path d="M8 3v4M16 3v4M4 10h16"/></svg>`,
  navInbox: `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 13l2-7.5A2 2 0 0 1 7.9 4h8.2a2 2 0 0 1 1.9 1.5L20 13v5a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-5z"/><path d="M4 13h4.5l1.5 2.5h4L15.5 13H20"/></svg>`,
  navScheduled: `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="8"/><path d="M12 8v4l2.8 1.8"/></svg>`,
  navAll: `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><rect x="4" y="4" width="6.5" height="6.5" rx="2"/><rect x="13.5" y="4" width="6.5" height="6.5" rx="2"/><rect x="4" y="13.5" width="6.5" height="6.5" rx="2"/><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="2"/></svg>`,
  navDone: `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="8"/><path d="M8.5 12.2l2.3 2.3 4.7-5"/></svg>`,
  folder: `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z"/></svg>`,
  brandCheck: `<svg class="ic-sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>`,
};

function renderProgressRing(done: number, total: number): string {
  const r = 4.8;
  const circ = 2 * Math.PI * r;
  const pct = total > 0 ? done / total : 0;
  const dash = (pct * circ).toFixed(2);
  return `<svg class="ring-prog" viewBox="0 0 14 14"><circle class="ring-bg" cx="7" cy="7" r="${r}"/><circle class="ring-fg" cx="7" cy="7" r="${r}" stroke-dasharray="${dash} ${circ.toFixed(2)}"/></svg>`;
}

function renderStatusIcon(status: TaskStatus): string {
  if (status === "done") {
    return `<svg class="ic-check" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.3L5 8.8l4.5-5.3"/></svg>`;
  }
  return `<svg class="ic-progress" viewBox="0 0 12 12" aria-hidden="true"><path d="M6 1.8a4.2 4.2 0 0 1 0 8.4V1.8z" fill="currentColor"/></svg>`;
}

function statusTip(status: TaskStatus): string {
  const c = L();
  if (status === "in_progress") return c.checkTipInProgress;
  if (status === "done") return c.checkTipDone;
  return c.checkTipTodo;
}

function renderStatusCircle(task: Pick<TodoNode, "id" | "priority" | "done" | "status">): string {
  const status = getTaskStatus(task);
  const cls = status === "done" ? "checked" : status === "in_progress" ? "in-progress" : "";
  const tip = statusTip(status);
  return `<button class="check-circle ${cls}" type="button" data-p="${task.priority}" data-status="${status}" data-toggle-done="${escapeHtml(task.id)}" title="${escapeHtml(tip)}" aria-label="${escapeHtml(tip)}">${renderStatusIcon(status)}</button>`;
}

function renderStatusGlyph(status: TaskStatus): string {
  if (status === "done") {
    return `<span class="status-glyph done"><svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M2.5 6.3L5 8.8l4.5-5.3"/></svg></span>`;
  }
  if (status === "in_progress") {
    return `<span class="status-glyph in-progress"><svg viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4.6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M6 2.8a3.2 3.2 0 0 1 0 6.4V2.8z" fill="currentColor"/></svg></span>`;
  }
  return `<span class="status-glyph todo"><svg viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4.5" fill="none" stroke="currentColor" stroke-width="1.3"/></svg></span>`;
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
    inProgress: "进行中",
    completed: "已完成",
    statusLabels: {
      todo: "待办",
      in_progress: "进行中",
      done: "已完成",
    } as Record<TaskStatus, string>,
    checkTipTodo: "点击进入进行中",
    checkTipInProgress: "进行中 · 点击完成",
    checkTipDone: "已完成 · 点击恢复待办",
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
    qaPlaceholder: "添加新任务，回车直接进入日程流...",
    qaAddBtn: "新建任务",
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
    groupInProgress: "进行中",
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
    fullscreenBtn: "全屏编辑",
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
    allDayLabel: "全天",
    amLabel: "上午",
    pmLabel: "下午",
    exactTimeLabel: "具体时间",
    timePointLabel: "时间点",
    timeRangeLabel: "时间段",
    dailyLabel: "每天",
    hourLabel: "时",
    minuteLabel: "分",
    customTimePlaceholder: "HH:mm",
    startTimeLabel: "开始时间",
    endTimeLabel: "结束时间",
    repeatLabel: "重复",
    tagBtnLabel: "标签",
    subTagPlaceholder: "标签名，回车添加",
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
    toastAiCreated: (title: string) => `AI 已创建任务「${title}」`,
    toastAiUpdated: (title: string) => `AI 已更新任务「${title}」`,
    toastAiDeleted: (n: number) => (n > 1 ? `AI 已删除 ${n} 个任务` : "AI 已删除 1 个任务"),
    toastInProgress: "已进入进行中",
    toastDone: "已完成",
    toastReopened: "已恢复为待办",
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
    rhythmTitle: "日程节奏",
    rhythmMonthTitle: (m: number) => `${m}月`,
    rhythmToggleTip: "显示 / 隐藏 7 日日程条",
    rhythmCollapse: "收起",
    rhythmExpand: "日历",
    rhythmFiltered: (label: string) => `${label}`,
    rhythmClear: "清除筛选",
    syncShortLocal: "本地",
    syncShortSynced: "已同步",
    syncShortSyncing: "同步中",
    syncShortError: "失败",
    syncShortIdle: "就绪",
    prioShort: ["高优", "中优", "低优", "常规"] as const,
    railShort: {
      today: "今天",
      in_progress: "进行",
      next7: "7天",
      inbox: "收集",
      scheduled: "排期",
      all: "全部",
      completed: "完成",
    } as Record<string, string>,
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
    inProgress: "In Progress",
    completed: "Completed",
    statusLabels: {
      todo: "To Do",
      in_progress: "In Progress",
      done: "Completed",
    } as Record<TaskStatus, string>,
    checkTipTodo: "Click to mark In Progress",
    checkTipInProgress: "In progress · Click to complete",
    checkTipDone: "Completed · Click to reopen",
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
    qaPlaceholder: "Add a task, press Enter...",
    qaAddBtn: "Add Task",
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
    groupInProgress: "In Progress",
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
    allDayLabel: "All day",
    amLabel: "AM",
    pmLabel: "PM",
    exactTimeLabel: "Exact",
    timePointLabel: "Point",
    timeRangeLabel: "Range",
    dailyLabel: "Daily",
    hourLabel: "Hr",
    minuteLabel: "Min",
    customTimePlaceholder: "HH:mm",
    startTimeLabel: "Start Time",
    endTimeLabel: "End Time",
    repeatLabel: "Repeat",
    tagBtnLabel: "Tags",
    subTagPlaceholder: "Tag, Enter to add",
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
    toastAiCreated: (title: string) => `AI created "${title}"`,
    toastAiUpdated: (title: string) => `AI updated "${title}"`,
    toastAiDeleted: (n: number) => (n > 1 ? `AI deleted ${n} tasks` : "AI deleted 1 task"),
    toastInProgress: "Moved to In Progress",
    toastDone: "Completed",
    toastReopened: "Reopened",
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
    rhythmTitle: "Rhythm",
    rhythmMonthTitle: (m: number) => `${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][m - 1] ?? `${m}`}`,
    rhythmToggleTip: "Toggle 7-day calendar strip",
    rhythmCollapse: "Hide",
    rhythmExpand: "Calendar",
    rhythmFiltered: (label: string) => `${label}`,
    rhythmClear: "Clear",
    syncShortLocal: "Local",
    syncShortSynced: "Synced",
    syncShortSyncing: "Syncing",
    syncShortError: "Error",
    syncShortIdle: "Ready",
    prioShort: ["High", "Med", "Low", "None"] as const,
    railShort: {
      today: "Today",
      in_progress: "Doing",
      next7: "7d",
      inbox: "Inbox",
      scheduled: "Plan",
      all: "All",
      completed: "Done",
    } as Record<string, string>,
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

interface SubtaskDraft extends ScheduleFields {
  priority: PriorityNum;
  tags: string[];
}

function createEmptySubDraft(): SubtaskDraft {
  return {
    startDate: "",
    startTime: "",
    dueDate: "",
    dueTime: "",
    repeat: "none",
    priority: 2,
    tags: [],
  };
}

interface DeletedUndoEntry {
  node: TodoNode;
  parentId: string | null;
  index: number;
}

type SyncProvider = "local" | "nutstore" | "s3";
type SyncPhase = "local" | "idle" | "syncing" | "synced" | "error";

interface SyncConfig {
  syncProvider: SyncProvider;
  syncAuto: boolean;
  nutstoreUsername: string;
  nutstorePassword: string;
}

type MediaProvider = "none" | "s3";
type MediaUploadMode = "onDemand" | "auto";
type S3Preset = "r2" | "oss" | "cos" | "kodo" | "minio" | "custom";

interface MediaConfig {
  mediaProvider: MediaProvider;
  mediaUploadMode: MediaUploadMode;
  s3Preset: S3Preset;
  s3Endpoint: string;
  s3Region: string;
  s3Bucket: string;
  s3AccessKey: string;
  s3SecretKey: string;
  s3PublicBaseUrl: string;
  s3Prefix: string;
  s3ForcePathStyle: boolean;
}

const S3_PRESETS: Record<
  S3Preset,
  {
    label: { zh: string; en: string };
    region: string;
    forcePathStyle: boolean;
    endpointHint: string;
    publicHint: string;
    regionHint: string;
  }
> = {
  r2: {
    label: { zh: "Cloudflare R2", en: "Cloudflare R2" },
    region: "auto",
    forcePathStyle: false,
    endpointHint: "https://<account-id>.r2.cloudflarestorage.com",
    publicHint: "https://img.example.com",
    regionHint: "auto",
  },
  oss: {
    label: { zh: "阿里云 OSS", en: "Aliyun OSS" },
    region: "oss-cn-hangzhou",
    forcePathStyle: false,
    endpointHint: "https://oss-cn-hangzhou.aliyuncs.com",
    publicHint: "https://<bucket>.oss-cn-hangzhou.aliyuncs.com",
    regionHint: "oss-cn-hangzhou",
  },
  cos: {
    label: { zh: "腾讯云 COS", en: "Tencent COS" },
    region: "ap-guangzhou",
    forcePathStyle: false,
    endpointHint: "https://cos.ap-guangzhou.myqcloud.com",
    publicHint: "https://<bucket>-<appid>.cos.ap-guangzhou.myqcloud.com",
    regionHint: "ap-guangzhou",
  },
  kodo: {
    label: { zh: "七牛 Kodo", en: "Qiniu Kodo" },
    region: "cn-east-1",
    forcePathStyle: false,
    endpointHint: "https://s3.cn-east-1.qiniucs.com",
    publicHint: "https://cdn.example.com",
    regionHint: "cn-east-1",
  },
  minio: {
    label: { zh: "MinIO", en: "MinIO" },
    region: "us-east-1",
    forcePathStyle: true,
    endpointHint: "https://minio.example.com",
    publicHint: "https://minio.example.com/<bucket>",
    regionHint: "us-east-1",
  },
  custom: {
    label: { zh: "自定义 S3", en: "Custom S3" },
    region: "us-east-1",
    forcePathStyle: false,
    endpointHint: "https://s3.example.com",
    publicHint: "https://cdn.example.com",
    regionHint: "us-east-1",
  },
};

interface AppState {
  locale: Locale;
  placement: "sidebar" | "mainTab";
  projects: ProjectRef[];
  filterProjectId: string;
  activeNav: string;
  selectedDayYmd: string | null;
  rhythmCollapsed: boolean;
  viewMode: "list" | "kanban";
  sortBy: SortMode;
  searchOpen: boolean;
  search: string;
  doneCollapsed: boolean;
  selectedId: string | null;
  panelWidths: { nav: number; detail: number };
  notesMode: "preview" | "edit";
  expandedIds: Set<string>;
  expandedDoneSubIds: Set<string>;
  inlineSubParentId: string | null;
  detailSubDraft: SubtaskDraft;
  inlineSubDraft: SubtaskDraft;
  addingDetailSubTag: boolean;
  addingInlineSubTag: boolean;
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
  mediaCfg: MediaConfig;
}

const PANEL_WIDTH_STORAGE_KEY = "mcode-todos-panel-widths-v3";
const PANEL_WIDTH_KV_KEY = "todos.panelWidths.v3";
const UI_STATE_STORAGE_KEY = "mcode-todos-ui-state-v1";
const LIVE_PATCH_STORAGE_KEY = "mcode-todos-live-patch-v1";
const LAST_FOCUS_SYNC_KEY = "mcode-todos-last-focus-sync";
const TRACKED_EDIT_IDS = new Set([
  "detailNotesInput",
  "detailTitleInput",
  "readerTextarea",
  "qaTitle",
  "searchInput",
]);
type TrackedEditId = "detailNotesInput" | "detailTitleInput" | "readerTextarea" | "qaTitle" | "searchInput";

interface UiSessionSnapshot {
  v: 1;
  savedAt: number;
  filterProjectId: string;
  activeNav: string;
  selectedDayYmd?: string | null;
  rhythmCollapsed?: boolean;
  viewMode: "list" | "kanban";
  searchOpen: boolean;
  search: string;
  doneCollapsed: boolean;
  selectedId: string | null;
  notesMode: "preview" | "edit";
  expandedIds: string[];
  qaTitle: string;
  qa: AppState["qa"];
  drawerOpen: boolean;
  drawerFullPage: boolean;
  returnStack: Array<{
    taskId: string;
    fullPage: boolean;
    notesMode: "preview" | "edit";
    scrollTop: number;
  }>;
  readerOpen: boolean;
  readerMode: "split" | "preview";
  scroll: {
    navScroll?: number;
    taskScroll: number;
    kanbanScrollLeft?: number;
    detailBody: number;
    notesInput: number;
    notesPreview: number;
    readerInput: number;
    readerPreview: number;
  };
  activeEdit: {
    id: TrackedEditId;
    selStart: number;
    selEnd: number;
  } | null;
  unsavedTaskPatch: {
    id: string;
    title: string;
    notes: string;
    updatedAt: number;
  } | null;
}

let uiRestoring = true;
let uiSaveTimer: number | null = null;
let lastActiveEdit: UiSessionSnapshot["activeEdit"] = null;
let lastEditedTaskPatch: UiSessionSnapshot["unsavedTaskPatch"] = null;
let lastScrollTops: UiSessionSnapshot["scroll"] = {
  navScroll: 0,
  taskScroll: 0,
  kanbanScrollLeft: 0,
  detailBody: 0,
  notesInput: 0,
  notesPreview: 0,
  readerInput: 0,
  readerPreview: 0,
};

function readCurrentScrollTops(): UiSessionSnapshot["scroll"] {
  const num = (v: number | undefined, fallback: number) =>
    typeof v === "number" && Number.isFinite(v) ? v : fallback;
  const navColEl = document.getElementById("navCol");
  const taskScrollEl = document.getElementById("taskScroll");
  const kanbanEl = document.querySelector<HTMLElement>(".kanban-board");
  const detailBodyEl = document.getElementById("detailCol")?.querySelector<HTMLElement>(".detail-body");
  const notesInputEl = document.getElementById("detailNotesInput");
  const notesPreviewEl = document.getElementById("detailNotesPreview");
  const readerInputEl = document.getElementById("readerTextarea");
  const readerPreviewEl = document.getElementById("readerPreview");
  return {
    navScroll: navColEl ? num(navColEl.scrollTop, lastScrollTops.navScroll ?? 0) : (lastScrollTops.navScroll ?? 0),
    taskScroll: taskScrollEl ? num(taskScrollEl.scrollTop, lastScrollTops.taskScroll) : lastScrollTops.taskScroll,
    kanbanScrollLeft: kanbanEl
      ? num(kanbanEl.scrollLeft, lastScrollTops.kanbanScrollLeft ?? 0)
      : (lastScrollTops.kanbanScrollLeft ?? 0),
    detailBody: detailBodyEl ? num(detailBodyEl.scrollTop, lastScrollTops.detailBody) : lastScrollTops.detailBody,
    notesInput: notesInputEl ? num(notesInputEl.scrollTop, lastScrollTops.notesInput) : lastScrollTops.notesInput,
    notesPreview: notesPreviewEl
      ? num(notesPreviewEl.scrollTop, lastScrollTops.notesPreview)
      : lastScrollTops.notesPreview,
    readerInput: readerInputEl ? num(readerInputEl.scrollTop, lastScrollTops.readerInput) : lastScrollTops.readerInput,
    readerPreview: readerPreviewEl
      ? num(readerPreviewEl.scrollTop, lastScrollTops.readerPreview)
      : lastScrollTops.readerPreview,
  };
}

function persistLiveTaskPatch(patch: UiSessionSnapshot["unsavedTaskPatch"]): void {
  lastEditedTaskPatch = patch;
  try {
    if (patch) window.localStorage.setItem(LIVE_PATCH_STORAGE_KEY, JSON.stringify(patch));
    else window.localStorage.removeItem(LIVE_PATCH_STORAGE_KEY);
  } catch {
    // ignore storage quota errors
  }
}

function readLiveTaskPatch(): UiSessionSnapshot["unsavedTaskPatch"] {
  try {
    const raw = window.localStorage.getItem(LIVE_PATCH_STORAGE_KEY);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<NonNullable<UiSessionSnapshot["unsavedTaskPatch"]>>;
    if (!p || typeof p.id !== "string" || typeof p.updatedAt !== "number") return null;
    return { id: p.id, title: String(p.title ?? ""), notes: String(p.notes ?? ""), updatedAt: p.updatedAt };
  } catch {
    return null;
  }
}

function captureActiveEditFromElement(el: HTMLElement | null): void {
  if (!el || !TRACKED_EDIT_IDS.has(el.id)) return;
  const field = el as HTMLInputElement | HTMLTextAreaElement;
  lastActiveEdit = {
    id: el.id as TrackedEditId,
    selStart: field.selectionStart ?? field.value.length,
    selEnd: field.selectionEnd ?? field.value.length,
  };
}

function saveUiSessionSnapshot(): void {
  if (uiRestoring) return;
  if (uiSaveTimer !== null) {
    window.clearTimeout(uiSaveTimer);
    uiSaveTimer = null;
  }
  const activeEl = document.activeElement as HTMLElement | null;
  captureActiveEditFromElement(activeEl);
  lastScrollTops = readCurrentScrollTops();
  const detailCol = document.getElementById("detailCol");
  const qaTitleEl = document.getElementById("qaTitle") as HTMLInputElement | null;
  const readerMask = document.getElementById("readerModalMask");
  const readerPreviewOnly = Boolean(document.getElementById("readerSplit")?.classList.contains("preview-only"));

  const snap: UiSessionSnapshot = {
    v: 1,
    savedAt: Date.now(),
    filterProjectId: state.filterProjectId,
    activeNav: state.activeNav,
    viewMode: state.viewMode,
    searchOpen: state.searchOpen,
    search: state.search,
    doneCollapsed: state.doneCollapsed,
    selectedId: state.selectedId,
    notesMode: state.notesMode,
    expandedIds: Array.from(state.expandedIds),
    qaTitle: qaTitleEl?.value ?? "",
    qa: { ...state.qa },
    drawerOpen: Boolean(detailCol?.classList.contains("mobile-open")),
    drawerFullPage: Boolean(detailCol?.classList.contains("mobile-full")),
    returnStack: detailReturnStack.map((e) => ({
      taskId: e.taskId,
      fullPage: e.fullPage,
      notesMode: e.notesMode,
      scrollTop: e.scrollTop,
    })),
    readerOpen: Boolean(readerMask?.classList.contains("open")),
    readerMode: readerPreviewOnly ? "preview" : "split",
    scroll: lastScrollTops,
    activeEdit: lastActiveEdit,
    unsavedTaskPatch: lastEditedTaskPatch,
  };
  try {
    window.localStorage.setItem(UI_STATE_STORAGE_KEY, JSON.stringify(snap));
  } catch {
    // ignore storage quota errors
  }
}

function scheduleUiSessionSave(): void {
  if (uiRestoring) return;
  if (uiSaveTimer !== null) window.clearTimeout(uiSaveTimer);
  uiSaveTimer = window.setTimeout(() => {
    uiSaveTimer = null;
    saveUiSessionSnapshot();
  }, 150);
}

function readUiSessionSnapshot(): UiSessionSnapshot | null {
  try {
    const raw = window.localStorage.getItem(UI_STATE_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<UiSessionSnapshot>;
    if (!parsed || parsed.v !== 1) return null;
    return parsed as UiSessionSnapshot;
  } catch {
    return null;
  }
}

function flushOnHideOrBlur(): void {
  if (uiRestoring) return;
  saveUiSessionSnapshot();
  if (saveTimer !== null) {
    window.clearTimeout(saveTimer);
    saveTimer = null;
    void saveSnapshot({
      tasks: state.tasks,
      lists: state.lists,
      sortBy: state.sortBy,
      panelWidths: state.panelWidths,
      tombstones: state.tombstones,
      lastSyncedAt: state.lastSyncedAt,
    });
  }
  if (workerPushTimer !== null) {
    window.clearTimeout(workerPushTimer);
    workerPushTimer = null;
    void pushWorkerState();
  }
}

function setReaderMode(mode: "split" | "preview"): void {
  document.querySelectorAll<HTMLElement>("[data-rmode]").forEach((b) => {
    b.classList.toggle("active", b.dataset.rmode === mode);
  });
  const previewOnly = mode === "preview";
  const editPane = document.getElementById("readerEditPane");
  if (editPane) editPane.style.display = previewOnly ? "none" : "flex";
  document.getElementById("readerSplit")?.classList.toggle("preview-only", previewOnly);
}
const PANEL_BOUNDS = {
  navDefault: 224,
  navMin: 68,
  navMax: 280,
  detailDefault: 380,
  detailMin: 296,
  detailMax: 680,
  listMin: 240,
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
  selectedDayYmd: null,
  rhythmCollapsed: true,
  viewMode: "list",
  sortBy: "date",
  searchOpen: false,
  search: "",
  doneCollapsed: false,
  selectedId: null,
  panelWidths: loadCachedPanelWidths(),
  notesMode: "preview",
  expandedIds: new Set<string>(),
  expandedDoneSubIds: new Set<string>(),
  inlineSubParentId: null,
  detailSubDraft: createEmptySubDraft(),
  inlineSubDraft: createEmptySubDraft(),
  addingDetailSubTag: false,
  addingInlineSubTag: false,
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
    nutstoreUsername: "",
    nutstorePassword: "",
  },
  mediaCfg: {
    mediaProvider: "none",
    mediaUploadMode: "onDemand",
    s3Preset: "r2",
    s3Endpoint: "",
    s3Region: "auto",
    s3Bucket: "",
    s3AccessKey: "",
    s3SecretKey: "",
    s3PublicBaseUrl: "",
    s3Prefix: "mcode-todos",
    s3ForcePathStyle: false,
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

function formatTimeToken(t: string): string {
  if (t === "am") return L().amLabel;
  if (t === "pm") return L().pmLabel;
  return t || "";
}

function formatScheduleLabel(s: ScheduleFields): string {
  const { startDate, startTime, dueDate, dueTime, repeat } = s;
  const st = formatTimeToken(startTime);
  const dt = formatTimeToken(dueTime);
  const today = todayYMD();

  if (!startDate && !dueDate) {
    if (repeat === "daily") return dt ? `${L().dailyLabel} ${dt}` : L().dailyLabel;
    return dt || st || "";
  }

  // Range with both start & end
  if (startDate && dueDate) {
    if (startDate === dueDate) {
      const d = repeat === "daily" && dueDate === today ? L().dailyLabel : formatDayShort(startDate);
      if (st && dt) return st === dt ? `${d} ${st}` : `${d} ${st}~${dt}`;
      if (st || dt) return `${d} ${st || dt}`;
      return repeat === "daily" && dueDate !== today ? `${formatDayShort(dueDate)} ${L().dailyLabel}` : d;
    }
    const left = st ? `${formatDayShort(startDate)} ${st}` : formatDayShort(startDate);
    const right = dt ? `${formatDayShort(dueDate)} ${dt}` : formatDayShort(dueDate);
    return `${left} ~ ${right}`;
  }

  // Only dueDate or only startDate
  const singleDate = dueDate || startDate;
  const d = repeat === "daily" && singleDate === today ? L().dailyLabel : formatDayShort(singleDate);
  const t = dueDate ? dt : st;
  if (repeat === "daily" && singleDate !== today) {
    return t ? `${formatDayShort(singleDate)} ${t}` : `${formatDayShort(singleDate)} · ${L().dailyLabel}`;
  }
  return t ? `${d} ${t}` : d;
}

function formatDayCompact(dateStr: string): string {
  if (!dateStr) return "";
  const today = todayYMD();
  const tomorrow = addDaysYMD(today, 1);
  const yesterday = addDaysYMD(today, -1);
  if (dateStr === today) return state.locale === "zh" ? "今天" : "Today";
  if (dateStr === tomorrow) return state.locale === "zh" ? "明天" : "Tmr";
  if (dateStr === yesterday) return state.locale === "zh" ? "昨天" : "Yest";
  const [, m, d] = dateStr.split("-");
  return `${Number(m)}/${Number(d)}`;
}

function formatScheduleCompact(s: ScheduleFields): string {
  const { startDate, startTime, dueDate, dueTime, repeat } = s;
  const st = formatTimeToken(startTime);
  const dt = formatTimeToken(dueTime);
  const today = todayYMD();

  if (!startDate && !dueDate) {
    if (repeat === "daily") return dt ? `${L().dailyLabel} ${dt}` : L().dailyLabel;
    return dt || st || "";
  }

  if (startDate && dueDate && startDate !== dueDate) {
    const [, sm, sd] = startDate.split("-").map(Number);
    const [, em, ed] = dueDate.split("-").map(Number);
    const leftShort = startDate === today ? (state.locale === "zh" ? "今" : "T") : `${sm}/${sd}`;
    const rightShort =
      dueDate === today
        ? (state.locale === "zh" ? "今" : "T")
        : dueDate === addDaysYMD(today, 1)
          ? (state.locale === "zh" ? "明" : "Tmr")
          : sm === em && startDate !== today
            ? `${ed}`
            : `${em}/${ed}`;
    return `${leftShort}–${rightShort}`;
  }

  const singleDate = dueDate || startDate;
  const d = repeat === "daily" && singleDate === today ? L().dailyLabel : formatDayCompact(singleDate);
  const t = dueDate ? dt : st;
  if (startDate && dueDate && startDate === dueDate && st && dt && st !== dt) {
    return `${d} ${st}~${dt}`;
  }
  return t ? `${d} ${t}` : d;
}

/* ── Persistence ── */

let saveTimer: number | null = null;
let localMutationSeq = 0;

function schedulePersist(opts?: { pushWorker?: boolean; triggerSync?: boolean }): void {
  const pushWorker = opts?.pushWorker !== false;
  const triggerSync = opts?.triggerSync !== false;
  if (pushWorker) localMutationSeq++;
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
  if (pushWorker) scheduleWorkerPush();
  if (triggerSync) scheduleAutoSync();
}

async function persistNow(triggerSync = true, pushWorker = true): Promise<void> {
  if (pushWorker) localMutationSeq++;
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
  if (pushWorker) scheduleWorkerPush();
  if (triggerSync) scheduleAutoSync();
}

/* ── Worker task store sync (AI tools read & write the worker copy) ── */

/**
 * The trusted worker keeps the authoritative copy that `@todos` and the
 * `task_*` chat tools operate on (it is reachable even with the panel closed).
 * The panel pushes its full state after every change; the worker answers with
 * a revision, and AI-side edits come back as `tasks.changed` events.
 */
let workerRev = 0;
let workerPushTimer: number | null = null;
let workerPushInFlight: Promise<boolean> | null = null;
let workerPushPending = false;
/** Timestamp of the most recent local keystroke in a notes textarea. */
let lastLocalNoteEditAt = 0;
/** Timestamp of the most recent local keystroke in the detail title textarea. */
let lastLocalTitleEditAt = 0;
/** Tracks active IME composition inside detail/reader text fields. */
let isImeComposing = false;
/** Set when a background renderDetail was deferred to protect active focus/IME. */
let pendingDetailRerender = false;
/** Task id & notes mode currently mounted in `#detailCol`. */
let detailRenderedTaskId: string | null = null;
let detailRenderedNotesMode: "preview" | "edit" | null = null;

interface WorkerTaskOp {
  op: "create" | "update" | "delete";
  task?: TodoNode;
  parentId?: string | null;
  ids?: string[];
}

interface WorkerTaskChange {
  rev: number;
  source: "ai" | "merge";
  ops?: WorkerTaskOp[];
  payload?: RemoteTodosPayload;
}

function toRemotePayload(): RemoteTodosPayload {
  const localMaxUpdated = Math.max(
    0,
    ...flattenTasks(state.tasks).map((t) => t.updatedAt || 0),
    ...Object.values(state.tombstones),
  );
  return {
    schemaVersion: 1,
    updatedAt: localMaxUpdated,
    tasks: state.tasks,
    lists: state.lists,
    sortBy: state.sortBy,
    tombstones: state.tombstones,
  };
}

function sameStringArray(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameImages(a: TodoNode["images"], b: TodoNode["images"]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (
      a[i].id !== b[i].id ||
      a[i].name !== b[i].name ||
      a[i].sizeBytes !== b[i].sizeBytes ||
      a[i].url !== b[i].url ||
      a[i].storageKey !== b[i].storageKey ||
      a[i].provider !== b[i].provider
    ) {
      return false;
    }
  }
  return true;
}

function sameTaskTree(a: TodoNode[], b: TodoNode[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.title !== y.title ||
      x.listId !== y.listId ||
      x.projectId !== y.projectId ||
      x.priority !== y.priority ||
      x.done !== y.done ||
      x.status !== y.status ||
      x.startDate !== y.startDate ||
      x.startTime !== y.startTime ||
      x.dueDate !== y.dueDate ||
      x.dueTime !== y.dueTime ||
      x.repeat !== y.repeat ||
      x.notes !== y.notes ||
      x.updatedAt !== y.updatedAt ||
      x.completedAt !== y.completedAt ||
      !sameStringArray(x.tags, y.tags) ||
      !sameImages(x.images, y.images) ||
      !sameTaskTree(x.children, y.children)
    ) {
      return false;
    }
  }
  return true;
}

function hasPayloadDataChanged(a: RemoteTodosPayload, b: RemoteTodosPayload): boolean {
  if (a.sortBy !== b.sortBy) return true;
  if (a.lists.length !== b.lists.length) return true;
  for (let i = 0; i < a.lists.length; i++) {
    if (
      a.lists[i].id !== b.lists[i].id ||
      a.lists[i].name !== b.lists[i].name ||
      a.lists[i].color !== b.lists[i].color
    ) {
      return true;
    }
  }
  const aTombKeys = Object.keys(a.tombstones);
  const bTombKeys = Object.keys(b.tombstones);
  if (aTombKeys.length !== bTombKeys.length) return true;
  for (const k of aTombKeys) {
    if (a.tombstones[k] !== b.tombstones[k]) return true;
  }
  return !sameTaskTree(a.tasks, b.tasks);
}

function isEditingDetailField(): boolean {
  if (isImeComposing) return true;
  const active = document.activeElement as HTMLElement | null;
  if (!active) return false;
  if (active.tagName !== "INPUT" && active.tagName !== "TEXTAREA") return false;
  const detailCol = document.getElementById("detailCol");
  return Boolean(detailCol && detailCol.contains(active));
}

function scheduleWorkerPush(): void {
  if (workerPushTimer !== null) window.clearTimeout(workerPushTimer);
  workerPushTimer = window.setTimeout(() => {
    workerPushTimer = null;
    void pushWorkerState();
  }, 400);
}

async function pushWorkerState(): Promise<boolean> {
  if (workerPushInFlight) {
    // Wait for the current push to finish so we always send the latest `workerRev`,
    // preventing overlapping pushes from triggering false `source: "merge"` events.
    workerPushPending = true;
    return workerPushInFlight;
  }
  workerPushPending = false;
  const run = (async () => {
    try {
      const res = await window.mcode.plugin.request<{ ok: boolean; rev: number; merged?: boolean }>(
        "tasks.replace",
        { payload: toRemotePayload(), baseRev: workerRev },
      );
      if (typeof res?.rev === "number" && res.rev > workerRev) workerRev = res.rev;
      return true;
    } catch (err) {
      window.mcode.log.error(`tasks.replace failed: ${String(err)}`);
      return false;
    } finally {
      workerPushInFlight = null;
      if (workerPushPending) {
        workerPushPending = false;
        scheduleWorkerPush();
      }
    }
  })();
  workerPushInFlight = run;
  return run;
}

/**
 * Boot-time reconciliation. The IndexedDB snapshot is only the UI cache: the
 * worker store wins where it has newer data (AI edits made while the panel was
 * closed), local wins where it is newer (pushes that failed), and the two are
 * unioned task-by-task with the same LWW + tombstone rules as cloud sync.
 */
async function syncWorkerStateOnBoot(): Promise<void> {
  try {
    const res = await window.mcode.plugin.request<{
      initialized: boolean;
      payload: RemoteTodosPayload | null;
      rev: number;
    }>("tasks.getAll");
    if (!res || !res.initialized || !res.payload || !Array.isArray(res.payload.tasks)) {
      // First run after upgrading: seed the worker from the local snapshot.
      void pushWorkerState();
      return;
    }
    workerRev = res.rev;
    const remote = res.payload;
    const localHasData = state.tasks.length > 0 || Object.keys(state.tombstones).length > 0;
    if (!localHasData) {
      state.tasks = normalizeTaskTree(remote.tasks);
      if (Array.isArray(remote.lists) && remote.lists.length > 0) state.lists = remote.lists;
      if (remote.sortBy === "manual" || remote.sortBy === "date" || remote.sortBy === "priority") {
        state.sortBy = remote.sortBy;
      }
      if (remote.tombstones && typeof remote.tombstones === "object") state.tombstones = remote.tombstones;
    } else {
      const merged = mergeRemotePayloads(toRemotePayload(), remote);
      state.tasks = merged.tasks;
      state.lists = merged.lists;
      state.sortBy = merged.sortBy;
      state.tombstones = merged.tombstones;
    }
    await persistNow(false);
  } catch (err) {
    window.mcode.log.warn(`tasks.getAll failed: ${String(err)}`);
  }
}

function ensureSelectedTaskExists(): void {
  if (state.selectedId && !findTaskWithPath(state.selectedId, state.tasks)) {
    state.selectedId = state.tasks[0]?.id ?? null;
  }
}

/** Apply an AI-side change (ops) or a merged full payload pushed by the worker. */
function applyWorkerChange(change: WorkerTaskChange): void {
  if (!change || typeof change.rev !== "number") return;
  if (change.rev <= workerRev) return;
  workerRev = change.rev;

  if (change.payload && Array.isArray(change.payload.tasks)) {
    const activeEl = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
    const prevSelectedId = state.selectedId;
    const prevSelected = prevSelectedId ? findTaskWithPath(prevSelectedId, state.tasks)?.task : null;
    const activeNotesVal =
      activeEl && (activeEl.id === "detailNotesInput" || activeEl.id === "readerTextarea")
        ? activeEl.value
        : null;
    const activeTitleVal =
      activeEl && activeEl.id === "detailTitleInput" ? activeEl.value : null;

    state.tasks = normalizeTaskTree(change.payload.tasks);
    if (Array.isArray(change.payload.lists) && change.payload.lists.length > 0) {
      state.lists = change.payload.lists;
    }
    if (change.payload.sortBy === "manual" || change.payload.sortBy === "date" || change.payload.sortBy === "priority") {
      state.sortBy = change.payload.sortBy;
    }
    if (change.payload.tombstones && typeof change.payload.tombstones === "object") {
      state.tombstones = change.payload.tombstones;
    }

    // Preserve live edits typed while the worker merge was in flight.
    let needsRePush = false;
    if (prevSelectedId && prevSelected) {
      const mergedSelected = findTaskWithPath(prevSelectedId, state.tasks)?.task;
      if (mergedSelected) {
        if (activeNotesVal !== null && mergedSelected.notes !== activeNotesVal) {
          mergedSelected.notes = activeNotesVal;
          mergedSelected.updatedAt = Math.max(mergedSelected.updatedAt, prevSelected.updatedAt, Date.now());
          needsRePush = true;
        }
        if (activeTitleVal !== null && mergedSelected.title !== activeTitleVal) {
          mergedSelected.title = activeTitleVal;
          mergedSelected.updatedAt = Math.max(mergedSelected.updatedAt, prevSelected.updatedAt, Date.now());
          needsRePush = true;
        }
      }
    }

    ensureSelectedTaskExists();
    schedulePersist({ pushWorker: needsRePush });
    renderAll({ preserveFocus: true });
    return;
  }

  const activeEl = document.activeElement as HTMLTextAreaElement | null;
  const activeTaskId = state.selectedId;
  const notices: string[] = [];
  let touchedSelectedTask = false;
  let updatedSelectedNotes: string | null = null;
  let keptLocalEdit = false;
  for (const op of change.ops ?? []) {
    if (op.op === "create" && op.task) {
      const node = normalizeTaskTree([op.task])[0];
      if (!node) continue;
      const existing = findTaskWithPath(node.id, state.tasks);
      const parent = !existing && op.parentId ? findTaskWithPath(op.parentId, state.tasks) : null;
      if (existing) {
        Object.assign(existing.task, node);
        if (existing.task.id === activeTaskId) touchedSelectedTask = true;
      } else if (parent) {
        parent.task.children.push(node);
        parent.task.updatedAt = Date.now();
        state.expandedIds.add(parent.task.id);
        if (parent.task.id === activeTaskId) touchedSelectedTask = true;
      } else {
        state.tasks.unshift(node);
      }
      notices.push(L().toastAiCreated(node.title));
    } else if (op.op === "update" && op.task) {
      const found = findTaskWithPath(op.task.id, state.tasks);
      if (!found) continue;
      const incoming = normalizeTaskTree([op.task])[0];
      if (!incoming) continue;
      const currentParentId = found.path.length > 1 ? found.path[found.path.length - 2].id : null;
      const targetParentId = op.parentId === undefined ? currentParentId : op.parentId;
      // The AI never rewrites children through `update`; keep the live subtree.
      const nextNode: TodoNode = { ...found.task, ...incoming, children: found.task.children };
      if (found.task.id === activeTaskId) {
        touchedSelectedTask = true;
        const notesBeingTyped =
          activeEl &&
          (activeEl.id === "detailNotesInput" || activeEl.id === "readerTextarea") &&
          (isImeComposing || Date.now() - lastLocalNoteEditAt < 2500);
        if (notesBeingTyped && nextNode.notes !== activeEl.value) {
          nextNode.notes = activeEl.value;
          nextNode.updatedAt = Math.max(nextNode.updatedAt, found.task.updatedAt, Date.now());
          keptLocalEdit = true;
        } else if (nextNode.notes !== found.task.notes) {
          updatedSelectedNotes = nextNode.notes;
        }
        const titleBeingTyped =
          activeEl &&
          activeEl.id === "detailTitleInput" &&
          (isImeComposing || Date.now() - lastLocalTitleEditAt < 2500);
        if (titleBeingTyped && nextNode.title !== activeEl.value) {
          nextNode.title = activeEl.value;
          nextNode.updatedAt = Math.max(nextNode.updatedAt, found.task.updatedAt, Date.now());
          keptLocalEdit = true;
        }
      }
      if (targetParentId !== currentParentId) {
        const idx = found.parentList.findIndex((x) => x.id === found.task.id);
        const targetParent = targetParentId ? findTaskWithPath(targetParentId, state.tasks) : null;
        if (idx < 0 || (targetParentId && !targetParent)) continue;
        found.parentList.splice(idx, 1);
        if (targetParent) {
          targetParent.task.children.push(nextNode);
          targetParent.task.updatedAt = Date.now();
          state.expandedIds.add(targetParent.task.id);
        } else {
          state.tasks.unshift(nextNode);
        }
      } else {
        Object.assign(found.task, nextNode);
      }
      notices.push(L().toastAiUpdated(incoming.title));
    } else if (op.op === "delete" && Array.isArray(op.ids)) {
      let removedCount = 0;
      for (const id of op.ids) {
        const found = findTaskWithPath(id, state.tasks);
        if (!found) continue;
        const idx = found.parentList.findIndex((x) => x.id === id);
        if (idx < 0) continue;
        if (id === activeTaskId) touchedSelectedTask = true;
        const [removed] = found.parentList.splice(idx, 1);
        markTaskTombstones(removed);
        removedCount++;
      }
      if (removedCount > 0) notices.push(L().toastAiDeleted(removedCount));
    }
  }
  if (notices.length === 0) return;
  ensureSelectedTaskExists();
  schedulePersist({ pushWorker: keptLocalEdit });
  if (
    updatedSelectedNotes !== null &&
    activeEl &&
    activeEl.id === "detailNotesInput" &&
    state.selectedId === activeTaskId &&
    !isImeComposing
  ) {
    const start = activeEl.selectionStart;
    const end = activeEl.selectionEnd;
    const scrollTop = activeEl.scrollTop;
    activeEl.value = updatedSelectedNotes;
    const clampedStart = Math.min(start, updatedSelectedNotes.length);
    const clampedEnd = Math.min(end, updatedSelectedNotes.length);
    activeEl.setSelectionRange(clampedStart, clampedEnd);
    activeEl.scrollTop = scrollTop;
    const cc = document.getElementById("notesCharCount");
    if (cc) cc.textContent = L().charsCount(updatedSelectedNotes.length);
  }
  if (touchedSelectedTask || state.selectedId !== activeTaskId) {
    renderAll({ preserveFocus: true });
  } else {
    renderNav();
    renderTaskList();
    updateQuickAddBadges();
  }
  showToast(notices.join(" · "));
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
  syncSubComposerExpanded();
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
  const navCol = document.getElementById("navCol");
  const railMode = nav < 126 ? "slim" : "wide";
  shell.dataset.rail = railMode;
  if (navCol) {
    navCol.dataset.rail = railMode;
  }
}

interface DetailReturnEntry {
  taskId: string;
  fullPage: boolean;
  notesMode: "preview" | "edit";
  scrollTop: number;
  underlayHtml: string;
  underlayScrollTop: number;
}

const detailReturnStack: DetailReturnEntry[] = [];

function clearDetailUnderlay(): void {
  const underlay = document.getElementById("detailUnderlay");
  if (!underlay) return;
  underlay.classList.remove("open");
  underlay.innerHTML = "";
}

function showDetailUnderlayFromHtml(html: string, scrollTop: number): void {
  const underlay = document.getElementById("detailUnderlay");
  if (!underlay) return;
  underlay.innerHTML = html;
  const body = underlay.querySelector<HTMLElement>(".detail-body");
  if (body) body.scrollTop = scrollTop;
  underlay.classList.add("open");
}

function captureCurrentDetailUnderlay(): { html: string; scrollTop: number } {
  const col = document.getElementById("detailCol");
  if (!col) return { html: "", scrollTop: 0 };
  const liveBody = col.querySelector<HTMLElement>(".detail-body");
  const scrollTop = liveBody?.scrollTop ?? 0;
  const clone = col.cloneNode(true) as HTMLElement;
  // Sync live textarea/input values and strip IDs to avoid duplicate DOM IDs.
  const liveFields = col.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
  const cloneFields = clone.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
  liveFields.forEach((f, idx) => {
    const cf = cloneFields[idx];
    if (!cf) return;
    if (cf.tagName === "TEXTAREA") cf.textContent = f.value;
    else cf.setAttribute("value", f.value);
  });
  clone.querySelectorAll("[id]").forEach((el) => el.removeAttribute("id"));
  return { html: clone.innerHTML, scrollTop };
}

function setDetailDrawerOpen(open: boolean, fullPage = false): void {
  const col = document.getElementById("detailCol");
  col?.classList.toggle("mobile-open", open);
  if (open) {
    col?.classList.toggle("mobile-full", fullPage);
  }
  document.getElementById("detailBackdrop")?.classList.toggle("open", open && !fullPage);
  scheduleUiSessionSave();
}

function resetDetailDrawerStack(): void {
  detailReturnStack.length = 0;
  clearDetailUnderlay();
}

function closeOrPopDetailDrawer(): void {
  while (detailReturnStack.length > 0) {
    const prev = detailReturnStack.pop()!;
    if (!findTaskWithPath(prev.taskId, state.tasks)) continue;
    state.selectedId = prev.taskId;
    state.notesMode = prev.notesMode;
    state.addingTag = false;
    renderTaskList();
    renderDetail();
    const body = document.getElementById("detailCol")?.querySelector<HTMLElement>(".detail-body");
    if (body) body.scrollTop = prev.scrollTop;
    const parentEntry = detailReturnStack[detailReturnStack.length - 1];
    if (parentEntry && !prev.fullPage) {
      showDetailUnderlayFromHtml(parentEntry.underlayHtml, parentEntry.underlayScrollTop);
    } else {
      clearDetailUnderlay();
    }
    setDetailDrawerOpen(true, prev.fullPage);
    return;
  }
  clearDetailUnderlay();
  setDetailDrawerOpen(false);
}

function updateResponsiveLayout(): void {
  const w = window.innerWidth;
  const effective = w >= 1040 ? "wide" : w >= 700 ? "medium" : "sidebar";
  if (document.documentElement.dataset.layout !== effective) {
    document.documentElement.dataset.layout = effective;
    if (effective !== "sidebar") {
      resetDetailDrawerStack();
      setDetailDrawerOpen(false);
    }
    renderRhythmStrip();
    renderTaskList();
  }
  applyPanelWidths();
  if (document.getElementById("datePopover")?.classList.contains("open")) {
    positionDatePopover();
  }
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

function timeSortToken(t: string): string {
  if (t === "am") return "08:00";
  if (t === "pm") return "13:00";
  return t || "99:99";
}

function sortKeyDate(t: TodoNode): string {
  const d = t.startDate || t.dueDate || (t.repeat === "daily" ? todayYMD() : "");
  if (!d) return "9999-99-99 99:99";
  const tm = t.startDate ? timeSortToken(t.startTime) : timeSortToken(t.dueTime);
  return `${d} ${tm}`;
}

function isTaskActiveOnDay(task: TodoNode, ymd: string): boolean {
  const s = task.startDate;
  const e = task.dueDate;
  let selfHit = false;
  if (s && e) selfHit = ymd >= s && ymd <= e;
  else if (s) selfHit = ymd === s;
  else if (e) selfHit = ymd === e;
  else if (task.repeat === "daily") selfHit = true;
  if (selfHit) return true;
  return task.children.some((kid) => isTaskActiveOnDay(kid, ymd));
}

function getFilteredTopTasks(): TodoNode[] {
  const today = todayYMD();
  const nav = state.activeNav;
  const q = state.search.trim();
  const dayFilter = state.selectedDayYmd;

  return getProjectScopedTasks()
    .filter((t) => {
      if (!matchesSearch(t, q)) return false;
      if (dayFilter && !isTaskActiveOnDay(t, dayFilter)) return false;
      if (nav === "completed") return t.done;
      if (nav === "in_progress") return isInProgress(t);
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
      const aProg = isInProgress(a);
      const bProg = isInProgress(b);
      if (aProg !== bProg) return aProg ? -1 : 1;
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
  setText("readerUploadImgLabel", c.uploadImg);
  setText("lbPrev", c.lbPrev);
  setText("lbNext", c.lbNext);
  setText("lbClose", c.lbClose);

  const toggleRhythmBtn = document.getElementById("toggleRhythmBtn");
  if (toggleRhythmBtn) {
    toggleRhythmBtn.title = c.rhythmToggleTip;
    toggleRhythmBtn.classList.toggle("active", !state.rhythmCollapsed || Boolean(state.selectedDayYmd));
  }
  const toggleSearchBtn = document.getElementById("toggleSearchBtn");
  if (toggleSearchBtn) {
    toggleSearchBtn.title = c.searchTip;
    toggleSearchBtn.classList.toggle("active", state.searchOpen);
  }
  const toggleViewModeBtn = document.getElementById("toggleViewModeBtn");
  if (toggleViewModeBtn) {
    toggleViewModeBtn.title = c.viewModeTip;
  }
  setText("modeListLabel", c.listView);
  setText("modeKanbanLabel", c.kanbanView);
  document.getElementById("modeListBtn")?.classList.toggle("active", state.viewMode === "list");
  document.getElementById("modeKanbanBtn")?.classList.toggle("active", state.viewMode === "kanban");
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
    inProgress: openTasks.filter((t) => isInProgress(t)).length,
    next7: openTasks.filter((t) => isActiveWithin7Days(t, today) || isOverdue(t, today)).length,
    inbox: openTasks.filter((t) => t.listId === "inbox").length,
    scheduled: openTasks.filter((t) => hasAnySchedule(t)).length,
    all: openTasks.length,
    completed: scoped.filter((t) => t.done).length,
  };

  const smartItems = [
    { id: "all", dot: "#7cb6f2", icon: IC.navAll, label: c.all, short: c.railShort.all, count: counts.all },
    { id: "today", dot: "#7cb6f2", icon: IC.navToday, label: c.today, short: c.railShort.today, count: counts.today },
    { id: "in_progress", dot: "#7cb6f2", icon: IC.navInProgress, label: c.inProgress, short: c.railShort.in_progress, count: counts.inProgress },
    { id: "next7", dot: "#ada0f2", icon: IC.navNext7, label: c.next7, short: c.railShort.next7, count: counts.next7 },
    { id: "inbox", dot: "#6ecaa0", icon: IC.navInbox, label: c.inbox, short: c.railShort.inbox, count: counts.inbox },
    { id: "scheduled", dot: "#e8be74", icon: IC.navScheduled, label: c.scheduled, short: c.railShort.scheduled, count: counts.scheduled },
    { id: "completed", dot: "#6ecaa0", icon: IC.navDone, label: c.completed, short: c.railShort.completed, count: counts.completed },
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
      <div class="nav-brand">
        <div class="nav-brand-left">
          <span class="nav-brand-logo" aria-hidden="true">${IC.brandCheck}</span>
          <span class="nav-brand-name">Mcode Todos</span>
        </div>
        <button class="nav-brand-sync" id="navBrandSync" type="button" data-sync-state="local">
          <i class="sync-dot"></i>
          <span class="nav-brand-sync-text">${escapeHtml(c.syncShortLocal)}</span>
        </button>
      </div>

      ${
        state.projects.length > 0
          ? `<div class="project-select-wrap">
              <button class="project-select-btn" id="projectScopeBtn" title="${escapeHtml(currentProjectLabel)}">
                <span class="nav-proj-ic">${IC.folder}</span>
                <span class="sel-text">${escapeHtml(currentProjectLabel)}</span>
                ${IC.chevron}
              </button>
            </div>`
          : ""
      }

      <div class="nav-block">
        <div class="nav-list">
          ${smartItems
            .map(
              (item) => `
            <button class="nav-item ${state.activeNav === item.id ? "active" : ""}" data-nav="${item.id}" title="${escapeHtml(item.label)}${item.count > 0 ? ` (${item.count})` : ""}">
              <span class="nav-svg-ic">${item.icon}</span>
              <span class="label" data-short="${escapeHtml(item.short)}">${escapeHtml(item.label)}</span>
              ${item.count > 0 ? `<span class="count">${item.count}</span>` : ""}
            </button>`,
            )
            .join("")}
        </div>
      </div>

      <div class="rail-sep"></div>

      <div class="nav-block nav-section-bordered">
        <div class="nav-section-title">
          <span>${escapeHtml(c.listsTitle)}</span>
          <button class="icon-btn nav-add-list-btn" id="openNewListBtn" title="${escapeHtml(c.addListTip)}">${IC.plus}</button>
        </div>
        <div class="nav-list nav-lists-orbs">
          ${customLists
            .map((l) => {
              const cnt = openTasks.filter((t) => t.listId === l.id).length;
              const key = `list:${l.id}`;
              return `
                <button class="nav-item nav-list-item ${state.activeNav === key ? "active" : ""}" data-nav="${escapeHtml(key)}" title="${escapeHtml(l.name)}${cnt > 0 ? ` (${cnt})` : ""}">
                  <span class="list-dot" style="background:${escapeHtml(l.color)}"></span>
                  <span class="label">${escapeHtml(l.name)}</span>
                  ${cnt > 0 ? `<span class="count">${cnt}</span>` : ""}
                  <span class="nav-del-btn" data-del-list="${escapeHtml(l.id)}" title="${escapeHtml(c.deleteBtn)}">✕</span>
                </button>`;
            })
            .join("")}
          <button class="rail-add-orb" id="openNewListBtnSlim" type="button" title="${escapeHtml(c.addListTip)}">${IC.plus}</button>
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
          ? `<div class="nav-block nav-tags-block nav-section-bordered">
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
    updateSyncStatusButton();
  }

  // Inline header tags (visible in wide mode next to title)
  const headerTagsEl = document.getElementById("headerTagsInline");
  if (headerTagsEl) {
    headerTagsEl.innerHTML = allTags
      .map((tg) => {
        const key = `tag:${tg}`;
        return `<button class="header-tag-pill ${state.activeNav === key ? "active" : ""}" data-nav="${escapeHtml(key)}" type="button">#${escapeHtml(tg)}</button>`;
      })
      .join("");
  }

  // Medium & Sidebar horizontal scrollable soft capsule filter strip
  const strip = document.getElementById("sidebarFilterStrip");
  if (strip) {
    stripPrimaryItems = smartItems.map((s) => ({ id: s.id, label: s.label, count: s.count }));
    stripExtraItems = [];
    strip.innerHTML =
      smartItems
        .map(
          (s) =>
            `<button class="chip ${state.activeNav === s.id ? "active" : ""}" data-nav="${s.id}" type="button"><span>${escapeHtml(s.label)}</span>${s.count > 0 ? `<span class="chip-num">${s.count}</span>` : ""}</button>`,
        )
        .join("") +
      customLists
        .map((l) => {
          const cnt = openTasks.filter((t) => t.listId === l.id).length;
          const key = `list:${l.id}`;
          return `<button class="chip ${state.activeNav === key ? "active" : ""}" data-nav="${escapeHtml(key)}" type="button"><span class="chip-dot" style="background:${escapeHtml(l.color)}"></span><span>${escapeHtml(l.name)}</span>${cnt > 0 ? `<span class="chip-num">${cnt}</span>` : ""}</button>`;
        })
        .join("") +
      allTags
        .map((tg) => {
          const key = `tag:${tg}`;
          return `<button class="chip ${state.activeNav === key ? "active" : ""}" data-nav="${escapeHtml(key)}" type="button">#${escapeHtml(tg)}</button>`;
        })
        .join("");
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
    in_progress: c.inProgress,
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

/* ── Interactive 7-Day Date Rhythm Strip ── */

function getIsoWeekLabel(ymd: string): string {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((dt.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${dt.getUTCFullYear()} W${String(weekNo).padStart(2, "0")}`;
}

function renderRhythmStrip(): void {
  const wrap = document.getElementById("rhythmWrap");
  if (!wrap) return;
  const c = L();
  const today = todayYMD();
  const isOpen = !state.rhythmCollapsed || Boolean(state.selectedDayYmd);
  const toggleBtn = document.getElementById("toggleRhythmBtn");
  if (toggleBtn) {
    toggleBtn.classList.toggle("active", isOpen);
    toggleBtn.title = c.rhythmToggleTip;
  }

  if (!isOpen) {
    wrap.classList.remove("open");
    wrap.innerHTML = "";
    return;
  }

  wrap.classList.add("open");
  const isNarrow = document.documentElement.dataset.layout === "sidebar";
  const allScoped = flattenTasks(getProjectScopedTasks());

  const days = [-2, -1, 0, 1, 2, 3, 4].map((offset) => {
    const ymd = addDaysYMD(today, offset);
    const [y, m, d] = ymd.split("-").map(Number);
    const dt = new Date(y, m - 1, d);
    const wd = c.weekdays[dt.getDay()];
    const isToday = offset === 0;
    const wkFull = isToday ? (state.locale === "zh" ? "今" : "T") : state.locale === "zh" ? `${wd}` : wd;

    let hasTask = false;
    let dotColor = "var(--success)";
    for (const t of allScoped) {
      const s = t.startDate;
      const e = t.dueDate;
      const hit = s && e ? ymd >= s && ymd <= e : s ? ymd === s : e ? ymd === e : false;
      if (!hit) continue;
      hasTask = true;
      if (!t.done && t.priority === 0) {
        dotColor = "var(--danger)";
        break;
      }
      if (!t.done) {
        dotColor = "var(--success)";
      }
    }

    return { ymd, dayNum: String(d), wkFull, isToday, hasTask, dotColor, isNarrow };
  });

  const selectedLabel = state.selectedDayYmd ? formatDayShort(state.selectedDayYmd) : "";
  const weekLabel = getIsoWeekLabel(state.selectedDayYmd || today);

  wrap.innerHTML = `
    <div class="day-strip">
      ${days
        .map(
          (d) => `
        <button class="day-pill ${d.isToday ? "is-today" : ""} ${state.selectedDayYmd === d.ymd ? "selected-day" : ""}" data-rhythm-day="${d.ymd}" type="button" title="${escapeHtml(d.ymd)} (${escapeHtml(weekLabel)})">
          <span class="day-wk">${escapeHtml(d.wkFull)}</span>
          <span class="day-num">${escapeHtml(d.dayNum)}</span>
          <span class="day-dot-single" style="background:${d.hasTask ? (state.selectedDayYmd === d.ymd ? "currentColor" : d.dotColor) : "transparent"}"></span>
        </button>`,
        )
        .join("")}
      ${
        state.selectedDayYmd
          ? `<button class="rhythm-clear-pill" id="clearRhythmDayBtn" type="button" title="${escapeHtml(c.rhythmClear)}">✕ ${escapeHtml(selectedLabel)}</button>`
          : ""
      }
    </div>
  `;
}

/* ── Column 2: Clean Recursive Task Tree & Kanban ── */

function renderTaskNode(task: TodoNode, depth: number, today: string): string {
  const c = L();
  const hasKids = task.children.length > 0;
  const isAddingHere = state.inlineSubParentId === task.id;
  const isExpanded = state.expandedIds.has(task.id) || isAddingHere;
  const isSelected = state.selectedId === task.id;
  const subStat = countSubtasks(task);
  const overdue = isOverdue(task, today);
  const isToday = isActiveToday(task, today) && !task.done;
  const dateText = formatScheduleCompact(task);
  const dateFullTitle = formatScheduleLabel(task);
  const hasNotes = task.notes.trim().length > 0;
  const imgCount = task.images.length;
  const hasTags = task.tags.length > 0;
  const status = getTaskStatus(task);
  const isCompactSingleLine = depth > 0 || task.done;

  // Compact inline date always stays right-aligned on Line 1 for crisp single-line scanning
  const inlineDateHtml = dateText
    ? `<span class="inline-date-badge ${task.done ? "muted" : overdue ? "overdue" : isToday ? "today" : ""}" title="${escapeHtml(dateFullTitle)}">
        <span>${escapeHtml(dateText)}</span>
        ${task.repeat !== "none" ? IC.repeat : ""}
      </span>`
    : "";

  const inlineTagsHtml = isCompactSingleLine && hasTags
    ? task.tags.slice(0, 1).map((tg) => `<span class="tag-dot tag-dot-inline">#${escapeHtml(tg)}</span>`).join("")
    : "";

  const inlineStatusHtml =
    isCompactSingleLine && status === "in_progress"
      ? `<span class="status-badge in-progress status-badge-inline" title="${escapeHtml(c.inProgress)}">${escapeHtml(c.inProgress)}</span>`
      : "";

  const inlineDocHtml =
    isCompactSingleLine && hasNotes
      ? `<span class="meta-inline meta-inline-doc" title="${escapeHtml(c.longTextTitle)}">${IC.doc}</span>`
      : "";

  const isRootOpen = depth === 0 && !task.done;
  const listObj = isRootOpen && !state.activeNav.startsWith("list:")
    ? state.lists.find((l) => l.id === task.listId)
    : undefined;
  const showPrioBadge = isRootOpen && (task.priority === 0 || task.priority === 1);

  const hasSecondLineMeta =
    !isCompactSingleLine &&
    (isInProgress(task) ||
      Boolean(listObj) ||
      showPrioBadge ||
      subStat.total > 0 ||
      hasNotes ||
      imgCount > 0 ||
      hasTags);

  const q = state.search.trim();
  const openKids = task.children.filter((kid) => !kid.done);
  const doneKids = task.children.filter((kid) => kid.done);
  const doneSubsOpen =
    state.expandedDoneSubIds.has(task.id) || Boolean(q && doneKids.some((k) => matchesSearch(k, q)));

  const childrenHtml =
    (hasKids || isAddingHere) && isExpanded
      ? `<div class="task-children">
          ${openKids.map((kid) => renderTaskNode(kid, depth + 1, today)).join("")}
          ${
            doneKids.length > 0
              ? `${renderDoneSubToggle(task.id, doneKids.length, doneSubsOpen)}${
                  doneSubsOpen ? doneKids.map((kid) => renderTaskNode(kid, depth + 1, today)).join("") : ""
                }`
              : ""
          }
          ${
            isAddingHere
              ? `<div class="inline-sub-composer" id="inlineSubComposer">
                  <div class="inline-sub-top">
                    <input id="inlineSubInput" data-parent-id="${escapeHtml(task.id)}" type="text" placeholder="${escapeHtml(c.subtaskPlaceholder)}" />
                    <button class="btn-primary-sm" type="button" data-commit-inline-sub="${escapeHtml(task.id)}">${escapeHtml(c.addBtn)}</button>
                  </div>
                  ${renderSubComposerToolsHtml(state.inlineSubDraft, "inlineSub", state.addingInlineSubTag)}
                </div>`
              : `<button class="inline-add-sub" data-open-inline-sub="${escapeHtml(task.id)}">${IC.plus}<span>${escapeHtml(c.addSubtask)}</span></button>`
          }
        </div>`
      : "";

  const rootCls = depth === 0 ? "is-root" : "is-sub";
  return `
    <div class="task-node ${rootCls} ${status === "done" ? "node-done" : ""} ${isSelected ? "node-selected" : ""} ${hasKids && isExpanded ? "node-expanded" : ""}" data-node="${escapeHtml(task.id)}">
      <div class="task-row ${isSelected ? "selected" : ""} ${status === "done" ? "done" : ""} ${status === "in_progress" ? "in-progress" : ""}" draggable="true" data-drag-task="${escapeHtml(task.id)}" data-select="${escapeHtml(task.id)}">
        <div class="task-row-lead">
          ${renderStatusCircle(task)}
        </div>

        <div class="task-row-main">
          <div class="task-row-top">
            <div class="task-row-title">${escapeHtml(task.title)}</div>
            <div class="task-row-trail">
              ${inlineStatusHtml}
              ${inlineTagsHtml}
              ${inlineDocHtml}
              ${inlineDateHtml}
              <div class="row-actions-wrap">
                <div class="row-actions">
                  <button class="row-action-btn" data-open-inline-sub="${escapeHtml(task.id)}" title="${escapeHtml(c.addSubtask)}">${IC.plus}</button>
                  <button class="row-action-btn danger" data-del-task="${escapeHtml(task.id)}" title="${escapeHtml(c.deleteBtn)}">${IC.trash}</button>
                </div>
              </div>
            </div>
          </div>
          ${
            hasSecondLineMeta
              ? `<div class="task-row-meta">
                  ${listObj ? `<span class="meta-list-label">${escapeHtml(listDisplayName(listObj))}</span>` : ""}
                  ${showPrioBadge ? `<span class="prio-badge prio-${task.priority}">${escapeHtml(c.prioShort[task.priority])}</span>` : ""}
                  ${
                    status === "in_progress"
                      ? `<span class="status-badge in-progress">${renderStatusGlyph("in_progress")}<span>${escapeHtml(c.inProgress)}</span></span>`
                      : ""
                  }
                  ${
                    subStat.total > 0
                      ? `<button class="subtask-toggle-pill ${isExpanded ? "open" : ""} ${subStat.done === subStat.total ? "sub-done" : ""}" data-toggle-expand="${escapeHtml(task.id)}" type="button" title="${escapeHtml(c.subtasksTitle)}">
                          ${renderProgressRing(subStat.done, subStat.total)}
                          <span>${subStat.done}/${subStat.total}</span>
                          <span class="sub-chv">${IC.caret}</span>
                        </button>`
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

  if (state.viewMode === "kanban") {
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
                    const inProg = isInProgress(t);
                    return `
                  <div class="kanban-card ${state.selectedId === t.id ? "selected" : ""} ${inProg ? "in-progress" : ""}" draggable="true" data-drag-task="${escapeHtml(t.id)}" data-select="${escapeHtml(t.id)}">
                    <div class="kanban-card-head">
                      ${renderStatusCircle(t)}
                      <div class="kanban-card-title">${escapeHtml(t.title)}</div>
                    </div>
                    <div class="task-row-meta">
                      ${inProg ? `<span class="status-badge in-progress">${renderStatusGlyph("in_progress")}<span>${escapeHtml(c.inProgress)}</span></span>` : ""}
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

  const renderDoneSection = (doneList: TodoNode[]): string => {
    if (doneList.length === 0) return "";
    if (state.activeNav === "completed") {
      return `
        <div class="group-header">
          <span>${escapeHtml(c.groupDone)}</span>
          <span class="group-count">${doneList.length}</span>
        </div>
        ${doneList.map((t) => renderTaskNode(t, 0, today)).join("")}`;
    }
    return `
      <button class="collapse-done-btn ${state.doneCollapsed ? "" : "open"}" id="toggleDoneGroupBtn" type="button">
        <span>${escapeHtml(c.groupDone)} · ${doneList.length}</span>
        <span class="chv">${IC.caret}</span>
      </button>
      ${state.doneCollapsed ? "" : doneList.map((t) => renderTaskNode(t, 0, today)).join("")}`;
  };

  if (state.sortBy === "manual") {
    const openList = items.filter((t) => !t.done);
    const doneList = items.filter((t) => t.done);
    container.innerHTML = `
      ${openList.map((t) => renderTaskNode(t, 0, today)).join("")}
      ${renderDoneSection(doneList)}
    `;
    hydrateVisibleImages();
    return;
  }

  const openGroups: Array<{ label: string; cls: string; list: TodoNode[] }> = [
    { label: c.groupInProgress, cls: "in-progress", list: [] },
    { label: c.groupOverdue, cls: "overdue", list: [] },
    { label: c.groupToday, cls: "", list: [] },
    { label: c.groupUpcoming, cls: "", list: [] },
    { label: c.groupNoDate, cls: "", list: [] },
  ];
  const doneList: TodoNode[] = [];

  for (const t of items) {
    if (t.done) doneList.push(t);
    else if (isInProgress(t)) openGroups[0].list.push(t);
    else if (isOverdue(t, today)) openGroups[1].list.push(t);
    else if (isActiveToday(t, today)) openGroups[2].list.push(t);
    else if (hasAnySchedule(t)) openGroups[3].list.push(t);
    else openGroups[4].list.push(t);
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
        ${g.list.map((t) => renderTaskNode(t, 0, today)).join("")}
      `,
      )
      .join("") + renderDoneSection(doneList);

  hydrateVisibleImages();
}

/* ── Column 3: Detail Workbench ── */

function renderDoneSubToggle(parentId: string, count: number, isOpen: boolean): string {
  const c = L();
  return `<button class="collapse-done-sub-btn ${isOpen ? "open" : ""}" data-toggle-done-subs="${escapeHtml(parentId)}" type="button">
    <span class="chv">${IC.caret}</span>
    <span>${escapeHtml(c.groupDone)} · ${count}</span>
  </button>`;
}

function renderDetailSubTree(children: TodoNode[], parentId: string): string {
  const c = L();
  if (children.length === 0) return "";
  const openKids = children.filter((kid) => !kid.done);
  const doneKids = children.filter((kid) => kid.done);
  const doneSubsOpen = state.expandedDoneSubIds.has(parentId);
  const renderRow = (kid: TodoNode): string => {
    const subStat = countSubtasks(kid);
    const sched = formatScheduleCompact(kid);
    const schedFull = formatScheduleLabel(kid);
    const kidStatus = getTaskStatus(kid);
    return `
      <div>
        <div class="detail-sub-row ${kidStatus === "done" ? "done" : ""} ${kidStatus === "in_progress" ? "in-progress" : ""}">
          <div class="detail-sub-lead">
            ${renderStatusCircle(kid)}
            <span class="detail-sub-title" data-select="${escapeHtml(kid.id)}">${escapeHtml(kid.title)}</span>
          </div>
          <div class="detail-sub-trail">
            ${kidStatus === "in_progress" ? `<span class="status-badge in-progress status-badge-inline">${escapeHtml(c.inProgress)}</span>` : ""}
            ${kid.tags.slice(0, 1).map((tg) => `<span class="tag-dot tag-dot-inline">#${escapeHtml(tg)}</span>`).join("")}
            ${subStat.total ? `<span class="detail-sub-date">${subStat.done}/${subStat.total}</span>` : ""}
            ${kid.images.length ? `<span class="detail-sub-date">${IC.image}${kid.images.length}</span>` : ""}
            ${sched ? `<span class="detail-sub-date" title="${escapeHtml(schedFull)}">${escapeHtml(sched)}</span>` : ""}
            <div class="detail-sub-actions">
              <button class="icon-btn" style="width:20px;height:20px" data-detail-sub-child="${escapeHtml(kid.id)}" title="${escapeHtml(c.addSubtask)}">${IC.plus}</button>
              <button class="icon-btn danger" style="width:20px;height:20px" data-del-task="${escapeHtml(kid.id)}" title="${escapeHtml(c.deleteBtn)}">${IC.trash}</button>
            </div>
          </div>
        </div>
        ${kid.children.length > 0 ? `<div class="detail-sub-children">${renderDetailSubTree(kid.children, kid.id)}</div>` : ""}
      </div>
    `;
  };
  return (
    openKids.map(renderRow).join("") +
    (doneKids.length > 0
      ? `${renderDoneSubToggle(parentId, doneKids.length, doneSubsOpen)}${doneSubsOpen ? doneKids.map(renderRow).join("") : ""}`
      : "")
  );
}

function renderNotesImgStrip(images: TodoNode["images"], showHint: boolean): string {
  if (images.length === 0) return "";
  const c = L();
  const zh = state.locale === "zh";
  return `<div class="notes-img-strip">
    ${images
      .map((im) => {
        const cached = getCachedImageUrl(im.id);
        const linkTitle = im.url
          ? zh
            ? "复制外链 URL"
            : "Copy public URL"
          : zh
            ? "上传到 S3 并复制外链"
            : "Upload to S3 & copy URL";
        return `<div class="notes-img-thumb" data-open-lb-id="${escapeHtml(im.id)}" title="${escapeHtml(im.name)} · ${escapeHtml(formatBytes(im.sizeBytes))}${im.url ? (zh ? " · 已上传图床" : " · Uploaded") : ""}">
          <img data-blob-id="${escapeHtml(im.id)}" ${cached ? `src="${cached}"` : ""} alt="${escapeHtml(im.name)}" />
          <button class="img-card-link ${im.url ? "has-url" : ""}" data-copy-img-url="${escapeHtml(im.id)}" type="button" title="${escapeHtml(linkTitle)}">${IC.link}</button>
          <button class="img-card-del" data-del-img="${escapeHtml(im.id)}" type="button" title="${escapeHtml(c.deleteBtn)}">✕</button>
        </div>`;
      })
      .join("")}
    ${showHint ? `<span class="notes-img-hint">${escapeHtml(c.dropFooterRight)}</span>` : ""}
  </div>`;
}

function renderTaskNotesPreview(task: TodoNode): string {
  const referenced = getReferencedImageIds(task.notes);
  const unreferenced = task.images.filter((im) => !referenced.has(im.id));
  const mdHtml = renderMarkdown(task.notes, unreferenced.length > 0 ? "" : L().notesEmpty);
  return mdHtml + renderNotesImgStrip(unreferenced, false);
}

function renderDetail(opts?: { preserveFocus?: boolean }): void {
  const c = L();
  const col = document.getElementById("detailCol");
  if (!col) return;
  const found = state.selectedId ? findTaskWithPath(state.selectedId, state.tasks) : null;
  if (!found) {
    detailRenderedTaskId = null;
    detailRenderedNotesMode = null;
    pendingDetailRerender = false;
    col.innerHTML = `<div class="empty-state" style="margin-top:64px">${escapeHtml(c.emptyDetail)}<br/><span>${escapeHtml(c.emptyDetailHint)}</span></div>`;
    return;
  }

  // Keep the live DOM intact while the user is editing a field in the same task
  // (protects cursor focus, selection, undo stack, scroll position, and IME composition).
  if (
    opts?.preserveFocus &&
    detailRenderedTaskId === state.selectedId &&
    detailRenderedNotesMode === state.notesMode &&
    isEditingDetailField()
  ) {
    pendingDetailRerender = true;
    return;
  }

  detailRenderedTaskId = state.selectedId;
  detailRenderedNotesMode = state.notesMode;
  pendingDetailRerender = false;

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

  const taskStatus = getTaskStatus(task);
  const prioOrder: PriorityNum[] = [3, 2, 1, 0];

  col.innerHTML = `
    <div class="detail-topbar">
      <div class="detail-topbar-left">
        <button class="ghost-btn back-btn" id="detailBackBtn">${IC.back}<span>${escapeHtml(c.backBtn)}</span></button>
        ${renderStatusCircle(task)}
        <button class="date-trigger-btn ${hasAnySchedule(task) ? (overdue ? "overdue" : "has-date") : ""}" id="detailDateBtn" title="${escapeHtml(dateLabel)}">
          ${IC.calendar}
          <span>${escapeHtml(dateLabel)}</span>
          ${task.repeat !== "none" ? IC.repeat : ""}
        </button>
      </div>
      <div class="header-actions">
        <button class="icon-btn" id="openReaderBtn" title="${escapeHtml(c.fullscreenBtn)}" aria-label="${escapeHtml(c.fullscreenBtn)}">${IC.expand}</button>
        <button class="icon-btn danger" id="detailDeleteBtn" title="${escapeHtml(c.deleteBtn)}" aria-label="${escapeHtml(c.deleteBtn)}">${IC.trash}</button>
      </div>
    </div>

    <div class="detail-body">
      ${breadcrumbHtml}

      <div class="detail-head-block">
        <textarea class="detail-title-input" id="detailTitleInput" rows="1">${escapeHtml(task.title)}</textarea>

        <!-- 3-Stage Tactile Status Control -->
        <div class="seg-status-control" role="group">
          ${(["todo", "in_progress", "done"] as TaskStatus[])
            .map(
              (st) => `
            <button class="seg-status-opt ${taskStatus === st ? "active" : ""}" data-detail-set-status="${st}" data-st="${st}" type="button">
              ${escapeHtml(c.statusLabels[st])}
            </button>`,
            )
            .join("")}
        </div>

        <!-- Visual Segmented Priority + List & Tags -->
        <div class="detail-meta-strip">
          <div class="seg-prio-group" role="group">
            ${prioOrder
              .map(
                (pr) => `
              <button class="seg-prio-btn ${task.priority === pr ? "active" : ""}" data-detail-set-prio="${pr}" data-pr="${pr}" type="button" title="${escapeHtml(c.priorityDetail[pr])}">
                ${escapeHtml(c.prioShort[pr])}
              </button>`,
              )
              .join("")}
          </div>
          <button class="prop-select-btn" id="detailListBtn">
            <span class="list-dot" style="background:${escapeHtml(taskListObj?.color ?? "#7cb6f2")}"></span>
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
              : `<button class="ghost-btn tag-add-btn" id="addTagBtn">${escapeHtml(c.addTag)}</button>`
          }
        </div>
      </div>

      <!-- 1. Notes (with integrated image upload, paste, drag-drop & preview) -->
      <div class="detail-section detail-card-section">
        <div class="section-head">
          <span class="section-label">${IC.doc}<span>${escapeHtml(c.longTextTitle)}</span></span>
          <div class="section-tools">
            ${
              state.notesMode === "preview"
                ? `<button class="ghost-btn" id="uploadImgBtn" type="button" title="${escapeHtml(c.dropHint)}">${IC.image}<span>${escapeHtml(c.uploadImg)}</span></button>`
                : ""
            }
            <div class="mini-seg-tabs">
              <button class="mini-seg-btn ${state.notesMode === "preview" ? "active" : ""}" data-notes-mode="preview" type="button">${escapeHtml(c.previewTab)}</button>
              <button class="mini-seg-btn ${state.notesMode === "edit" ? "active" : ""}" data-notes-mode="edit" type="button">${escapeHtml(c.editTab)}</button>
            </div>
          </div>
        </div>
        <div class="notes-box" id="imgDropzone">
          ${
            state.notesMode === "edit"
              ? `<div class="md-toolbar">
                  <div class="md-toolbar-btns">
                    <button type="button" data-md-insert="## ">H2</button>
                    <button type="button" data-md-insert="**text**">B</button>
                    <button type="button" data-md-insert="- ">•</button>
                    <button type="button" data-md-insert="- [ ] ">☑</button>
                    <button type="button" data-md-insert="> ">“</button>
                    <button type="button" data-md-insert="\`\`\`\n\n\`\`\`">&lt;/&gt;</button>
                    <span class="md-toolbar-sep"></span>
                    <button type="button" id="uploadImgBtn" title="${escapeHtml(c.dropHint)}">${IC.image}</button>
                  </div>
                  <span class="char-count" id="notesCharCount">${escapeHtml(c.charsCount(task.notes.length))}</span>
                </div>
                <textarea class="notes-textarea" id="detailNotesInput" placeholder="${escapeHtml(c.notesPlaceholder)}">${escapeHtml(task.notes)}</textarea>
                <div id="notesEditImgFooter">${renderNotesImgStrip(task.images, true)}</div>`
              : `<div class="notes-preview" id="detailNotesPreview" title="${escapeHtml(c.dblClickEdit)}">${renderTaskNotesPreview(task)}</div>`
          }
        </div>
      </div>

      <!-- 2. Nested Subtasks -->
      <div class="detail-section detail-card-section">
        <div class="section-head">
          <span class="section-label">${IC.branch}<span>${escapeHtml(c.subtasksTitle)} ${subStat.total ? `(${subStat.done}/${subStat.total})` : ""}</span></span>
          ${subStat.total > 0 ? `<span class="sub-pct-badge">${pct}%</span>` : ""}
        </div>
        ${subStat.total > 0 ? `<div class="sub-progress-bar"><i style="width:${pct}%"></i></div>` : ""}
        <div class="detail-sub-tree">
          ${renderDetailSubTree(task.children, task.id)}
        </div>
        <div class="sub-composer ${hasSubDraftMeta(state.detailSubDraft) || state.addingDetailSubTag ? "expanded" : ""}" id="detailSubComposer">
          <div class="sub-add-inline">
            ${IC.plus}
            <input id="detailNewSubInput" type="text" placeholder="${escapeHtml(c.detailSubPlaceholder)}" />
          </div>
          <div class="sub-composer-footer">
            ${renderSubComposerToolsHtml(state.detailSubDraft, "detailSub", state.addingDetailSubTag)}
            <button class="btn-primary-sm" id="detailNewSubBtn" type="button">${escapeHtml(c.addBtn)}</button>
          </div>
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

type DatePickerTarget =
  | { mode: "qa" }
  | { mode: "task"; taskId: string }
  | { mode: "detailSub" }
  | { mode: "inlineSub" };

let datePickerTarget: DatePickerTarget | null = null;
let datePickerAnchor: HTMLElement | null = null;
let pickerMode: "single" | "range" = "single";
let activeEndpoint: "start" | "end" = "start";
let activeTimeEndpoint: "start" | "end" = "start";
let exactTimePanelOpen = false;
let singleTimeRangeMode: "point" | "range" = "point";
let calYear = new Date().getFullYear();
let calMonth = new Date().getMonth();

function isClockTimeStr(t: string): boolean {
  return /^\d{2}:\d{2}$/.test(t);
}

function parseHM(hm: string): { h: number; m: number } | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hm ?? "").trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h < 0 || h > 23 || min < 0 || min > 59) return null;
  return { h, m: min };
}

function fmtHM(h: number, m: number): string {
  return `${String(Math.max(0, Math.min(23, h))).padStart(2, "0")}:${String(Math.max(0, Math.min(59, m))).padStart(2, "0")}`;
}

function coerceTimeInput(raw: string): string | null {
  const s = raw.trim().replace("：", ":");
  if (!s) return "";
  const lower = s.toLowerCase();
  if (lower === "am" || s === "上午") return "am";
  if (lower === "pm" || s === "下午") return "pm";
  const colonMatch = /^(\d{1,2}):(\d{1,2})$/.exec(s);
  if (colonMatch) {
    const h = Number(colonMatch[1]);
    const m = Number(colonMatch[2]);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return fmtHM(h, m);
    return null;
  }
  const compactMatch = /^(\d{1,2})(\d{2})$/.exec(s);
  if (compactMatch) {
    const h = Number(compactMatch[1]);
    const m = Number(compactMatch[2]);
    if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return fmtHM(h, m);
    return null;
  }
  const hourOnly = /^(\d{1,2})$/.exec(s);
  if (hourOnly) {
    const h = Number(hourOnly[1]);
    if (h >= 0 && h <= 23) return fmtHM(h, 0);
  }
  return null;
}

function formatTimeDisplay(val: string): string {
  if (!val) return L().allDayLabel;
  if (val === "am") return L().amLabel;
  if (val === "pm") return L().pmLabel;
  return val;
}

function isEditingStartTime(): boolean {
  if (pickerMode === "range") return activeTimeEndpoint === "start";
  return singleTimeRangeMode === "range" && activeTimeEndpoint === "start";
}

function getActiveTimeValue(cur: ScheduleFields): string {
  return isEditingStartTime() ? cur.startTime : cur.dueTime;
}

function ensureDatesPatch(cur: ScheduleFields, wantRangeDate: boolean): Partial<ScheduleFields> {
  const today = todayYMD();
  if (wantRangeDate) {
    const base = cur.startDate || cur.dueDate || today;
    const end = cur.dueDate && cur.dueDate >= base ? cur.dueDate : base;
    return { startDate: cur.startDate || base, dueDate: cur.dueDate || end };
  }
  if (!cur.dueDate && !cur.startDate) return { dueDate: today };
  return {};
}

function setActiveTimeValue(val: string): void {
  const cur = getDateTargetValue();
  const patch: Partial<ScheduleFields> = {};
  const isPeriod = val === "am" || val === "pm";

  if (pickerMode === "range") {
    if (val) Object.assign(patch, ensureDatesPatch(cur, true));
    if (activeTimeEndpoint === "start") patch.startTime = val;
    else patch.dueTime = val;
  } else if (singleTimeRangeMode === "range" && !isPeriod && val) {
    const d = cur.dueDate || cur.startDate || todayYMD();
    patch.startDate = d;
    patch.dueDate = d;
    if (activeTimeEndpoint === "start") {
      patch.startTime = val;
      if (isClockTimeStr(cur.dueTime) && val > cur.dueTime) {
        const p = parseHM(val);
        patch.dueTime = p ? fmtHM(Math.min(23, p.h + 1), p.m) : val;
      } else if (!isClockTimeStr(cur.dueTime)) {
        const p = parseHM(val);
        patch.dueTime = p ? fmtHM(Math.min(23, p.h + 1), p.m) : "";
      }
    } else {
      patch.dueTime = val;
      if (isClockTimeStr(cur.startTime) && val < cur.startTime) {
        patch.startTime = val;
      }
    }
  } else {
    if (val) Object.assign(patch, ensureDatesPatch(cur, false));
    patch.startDate = "";
    patch.startTime = "";
    patch.dueTime = val;
  }

  if (isPeriod || !val) {
    exactTimePanelOpen = false;
    if (pickerMode === "single") singleTimeRangeMode = "point";
  } else if (isClockTimeStr(val)) {
    exactTimePanelOpen = true;
  }
  applySchedulePatch(patch);
}

function getTimeModeTab(cur: ScheduleFields): "allday" | "am" | "pm" | "exact" {
  if (exactTimePanelOpen) return "exact";
  if (pickerMode === "single" && singleTimeRangeMode === "range" && (isClockTimeStr(cur.startTime) || isClockTimeStr(cur.dueTime))) {
    return "exact";
  }
  const active = getActiveTimeValue(cur);
  if (active === "am") return "am";
  if (active === "pm") return "pm";
  if (isClockTimeStr(active)) return "exact";
  return "allday";
}

function resolveDatePickerAnchor(): HTMLElement | null {
  if (datePickerAnchor && datePickerAnchor.isConnected) return datePickerAnchor;
  if (!datePickerTarget) return null;
  let resolved: HTMLElement | null = null;
  if (datePickerTarget.mode === "qa") {
    resolved = document.getElementById("qaDateBtn");
  } else if (datePickerTarget.mode === "detailSub") {
    resolved = document.getElementById("detailSubDateBtn");
  } else if (datePickerTarget.mode === "inlineSub") {
    resolved = document.getElementById("inlineSubDateBtn");
  } else if (state.selectedId === datePickerTarget.taskId) {
    resolved = document.getElementById("detailDateBtn");
  }
  if (resolved) datePickerAnchor = resolved;
  return resolved;
}

function positionDatePopover(): void {
  const pop = document.getElementById("datePopover");
  const anchor = resolveDatePickerAnchor();
  if (!pop || !anchor) return;
  const rect = anchor.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return;
  const popW = pop.offsetWidth || 332;
  const popH = Math.min(pop.offsetHeight || 420, window.innerHeight - 20);
  const left = Math.min(window.innerWidth - popW - 10, Math.max(8, rect.left));
  const spaceBelow = window.innerHeight - rect.bottom - 10;
  const spaceAbove = rect.top - 10;
  let top: number;
  if (spaceBelow >= popH || spaceBelow >= spaceAbove) {
    top = Math.min(window.innerHeight - popH - 10, Math.max(8, rect.bottom + 6));
  } else {
    top = Math.max(8, rect.top - popH - 6);
  }
  pop.style.left = `${left}px`;
  pop.style.top = `${top}px`;
}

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
  if (datePickerTarget.mode === "detailSub") {
    return {
      startDate: state.detailSubDraft.startDate,
      startTime: state.detailSubDraft.startTime,
      dueDate: state.detailSubDraft.dueDate,
      dueTime: state.detailSubDraft.dueTime,
      repeat: state.detailSubDraft.repeat,
    };
  }
  if (datePickerTarget.mode === "inlineSub") {
    return {
      startDate: state.inlineSubDraft.startDate,
      startTime: state.inlineSubDraft.startTime,
      dueDate: state.inlineSubDraft.dueDate,
      dueTime: state.inlineSubDraft.dueTime,
      repeat: state.inlineSubDraft.repeat,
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

function openDatePopover(anchor: HTMLElement, target: DatePickerTarget): void {
  datePickerTarget = target;
  datePickerAnchor = anchor;
  const cur = getDateTargetValue();
  const isMultiDay = Boolean(cur.startDate && cur.dueDate && cur.startDate !== cur.dueDate);
  pickerMode = isMultiDay ? "range" : "single";
  const isSingleTimeRange = !isMultiDay && Boolean(cur.startTime);
  singleTimeRangeMode = isSingleTimeRange ? "range" : "point";
  activeEndpoint = cur.startDate && !cur.dueDate ? "end" : "start";
  activeTimeEndpoint = isMultiDay || isSingleTimeRange ? "start" : "end";
  exactTimePanelOpen = isSingleTimeRange || isClockTimeStr(getActiveTimeValue(cur));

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
  pop.classList.add("open");
  backdrop.classList.add("open");
  positionDatePopover();
  syncQuickAddExpanded();
  syncSubComposerExpanded();
}

function closeDatePopover(): void {
  datePickerTarget = null;
  datePickerAnchor = null;
  document.getElementById("datePopover")?.classList.remove("open");
  document.getElementById("popoverBackdrop")?.classList.remove("open");
  syncQuickAddExpanded();
  syncSubComposerExpanded();
}

function applySchedulePatch(patch: Partial<ScheduleFields>): void {
  if (!datePickerTarget) return;
  if (datePickerTarget.mode === "qa") {
    Object.assign(state.qa, patch);
    updateQuickAddBadges();
  } else if (datePickerTarget.mode === "detailSub") {
    Object.assign(state.detailSubDraft, patch);
    updateDetailSubComposerBadges();
  } else if (datePickerTarget.mode === "inlineSub") {
    Object.assign(state.inlineSubDraft, patch);
    updateInlineSubComposerBadges();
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
  positionDatePopover();
}

function handleCalendarDayPick(ymd: string): void {
  if (pickerMode === "single") {
    const cur = getDateTargetValue();
    if (singleTimeRangeMode === "range" && cur.startTime) {
      applySchedulePatch({ startDate: ymd, dueDate: ymd });
    } else {
      applySchedulePatch({ startDate: "", startTime: "", dueDate: ymd });
    }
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
    cells.push(`<button class="${cls.join(" ")}" type="button" data-pick-date="${ymd}">${d}</button>`);
  }

  const isDaily = cur.repeat === "daily";
  const singleDateVal = cur.dueDate || cur.startDate;
  const quickBarHtml =
    pickerMode === "range"
      ? `<div class="quick-date-grid">
          <button class="qd-btn ${cur.startDate === today && cur.dueDate === today ? "active" : ""}" type="button" data-qr-start="${today}" data-qr-end="${today}">${escapeHtml(c.quickToday)}</button>
          <button class="qd-btn ${cur.startDate === today && cur.dueDate === tomorrow ? "active" : ""}" type="button" data-qr-start="${today}" data-qr-end="${tomorrow}">${escapeHtml(c.quick2Days)}</button>
          <button class="qd-btn ${cur.startDate === today && cur.dueDate === plus2 ? "active" : ""}" type="button" data-qr-start="${today}" data-qr-end="${plus2}">${escapeHtml(c.quick3Days)}</button>
          <button class="qd-btn" type="button" data-qr-clear="1">${escapeHtml(c.quickClear)}</button>
        </div>`
      : `<div class="quick-date-grid qdg-5">
          <button class="qd-btn ${!isDaily && singleDateVal === today ? "active" : ""}" type="button" data-qd="${today}">${escapeHtml(c.quickToday)}</button>
          <button class="qd-btn ${!isDaily && singleDateVal === tomorrow ? "active" : ""}" type="button" data-qd="${tomorrow}">${escapeHtml(c.quickTomorrow)}</button>
          <button class="qd-btn ${isDaily ? "active" : ""}" type="button" data-qd-daily="1">${escapeHtml(c.dailyLabel)}</button>
          <button class="qd-btn ${!isDaily && singleDateVal === nextWeek ? "active" : ""}" type="button" data-qd="${nextWeek}">${escapeHtml(c.quickNextWeek)}</button>
          <button class="qd-btn" type="button" data-qr-clear="1">${escapeHtml(c.quickClear)}</button>
        </div>`;

  const endpointsHtml =
    pickerMode === "range"
      ? `<div class="range-endpoints">
          <button class="endpoint-btn ${activeEndpoint === "start" ? "active" : ""}" type="button" data-ep="start">
            <span class="ep-label">${escapeHtml(c.startLabel)}</span>
            <span class="ep-val">${escapeHtml(cur.startDate ? formatDayShort(cur.startDate) : c.unsetDate)}</span>
          </button>
          <span style="color:var(--content-subtle);font-weight:600">→</span>
          <button class="endpoint-btn ${activeEndpoint === "end" ? "active" : ""}" type="button" data-ep="end">
            <span class="ep-label">${escapeHtml(c.endLabel)}</span>
            <span class="ep-val">${escapeHtml(cur.dueDate ? formatDayShort(cur.dueDate) : c.unsetDate)}</span>
          </button>
        </div>`
      : "";

  const timeModeTab = getTimeModeTab(cur);
  const activeTimeVal = getActiveTimeValue(cur);
  const parsedTime = parseHM(activeTimeVal);
  const selectedHour = parsedTime ? parsedTime.h : null;
  const selectedMin = parsedTime ? parsedTime.m : null;
  const showSingleTimeRange = pickerMode === "single" && singleTimeRangeMode === "range";

  const timeSummaryText =
    showSingleTimeRange && (cur.startTime || cur.dueTime)
      ? `${formatTimeDisplay(cur.startTime)} ~ ${formatTimeDisplay(cur.dueTime)}`
      : formatTimeDisplay(activeTimeVal);

  const pointPresets = ["09:00", "10:00", "14:00", "16:00", "18:00", "20:00"];
  const rangePresets: Array<{ start: string; end: string; label: string }> = [
    { start: "09:00", end: "12:00", label: "09:00~12:00" },
    { start: "14:00", end: "18:00", label: "14:00~18:00" },
    { start: "09:00", end: "18:00", label: "09:00~18:00" },
    { start: "19:00", end: "21:00", label: "19:00~21:00" },
  ];
  const allHours = Array.from({ length: 24 }, (_, h) => h);
  const minutes = [0, 15, 30, 45];

  const exactTimeTabsHtml =
    pickerMode === "range"
      ? `<div class="time-ep-tabs">
          <button class="time-ep-tab ${activeTimeEndpoint === "start" ? "active" : ""}" type="button" data-time-ep="start">
            <span>${escapeHtml(c.startTimeLabel)}</span>
            <strong>${escapeHtml(formatTimeDisplay(cur.startTime))}</strong>
          </button>
          <button class="time-ep-tab ${activeTimeEndpoint === "end" ? "active" : ""}" type="button" data-time-ep="end">
            <span>${escapeHtml(c.endTimeLabel)}</span>
            <strong>${escapeHtml(formatTimeDisplay(cur.dueTime))}</strong>
          </button>
        </div>`
      : showSingleTimeRange
        ? `<div class="time-ep-tabs">
            <button class="time-ep-tab ${activeTimeEndpoint === "start" ? "active" : ""}" type="button" data-time-ep="start">
              <span>${escapeHtml(c.startTimeLabel)}</span>
              <strong>${escapeHtml(cur.startTime || "--:--")}</strong>
            </button>
            <button class="time-ep-tab ${activeTimeEndpoint === "end" ? "active" : ""}" type="button" data-time-ep="end">
              <span>${escapeHtml(c.endTimeLabel)}</span>
              <strong>${escapeHtml(cur.dueTime || "--:--")}</strong>
            </button>
          </div>`
        : "";

  const exactPanelHtml =
    timeModeTab === "exact"
      ? `<div class="exact-time-panel">
          ${
            pickerMode === "single"
              ? `<div class="time-submode-seg">
                  <button class="${singleTimeRangeMode === "point" ? "active" : ""}" type="button" data-time-submode="point">${escapeHtml(c.timePointLabel)}</button>
                  <button class="${singleTimeRangeMode === "range" ? "active" : ""}" type="button" data-time-submode="range">${escapeHtml(c.timeRangeLabel)}</button>
                </div>`
              : ""
          }
          ${exactTimeTabsHtml}
          ${
            showSingleTimeRange
              ? `<div class="time-preset-row">
                  ${rangePresets
                    .map(
                      (rp) =>
                        `<button class="tp-chip ${cur.startTime === rp.start && cur.dueTime === rp.end ? "active" : ""}" type="button" data-time-range-preset="${rp.start}-${rp.end}">${rp.label}</button>`,
                    )
                    .join("")}
                </div>`
              : `<div class="time-preset-row">
                  ${pointPresets
                    .map(
                      (hm) =>
                        `<button class="tp-chip ${activeTimeVal === hm ? "active" : ""}" type="button" data-time-preset="${hm}">${hm}</button>`,
                    )
                    .join("")}
                </div>`
          }
          <div class="time-hour-grid">
            ${allHours
              .map(
                (h) =>
                  `<button class="tp-cell ${selectedHour === h ? "active" : ""}" type="button" data-time-hour="${h}">${String(h).padStart(2, "0")}</button>`,
              )
              .join("")}
          </div>
          <div class="time-min-row">
            <div class="tp-min-chips">
              ${minutes
                .map(
                  (m) =>
                    `<button class="tp-cell ${selectedMin === m ? "active" : ""}" type="button" data-time-min="${m}">:${String(m).padStart(2, "0")}</button>`,
                )
                .join("")}
            </div>
            <input type="text" id="calCustomTimeInput" class="tp-custom-input" inputmode="numeric" maxlength="5" placeholder="${escapeHtml(c.customTimePlaceholder)}" value="${escapeHtml(isClockTimeStr(activeTimeVal) ? activeTimeVal : "")}" />
          </div>
        </div>`
      : "";

  const repeatBtnHtml = `
    <button class="field-select-btn" type="button" id="calRepeatBtn">
      <span class="sel-text">${escapeHtml(c.repeatLabels[cur.repeat])}</span>
      ${IC.chevron}
    </button>
  `;

  const timeFieldsHtml = `
    <div class="time-picker-box">
      <div class="time-picker-head">
        <span class="tp-label">${escapeHtml(c.timeLabel)}</span>
        <span class="tp-current ${timeModeTab !== "allday" ? "has-val" : ""}">${escapeHtml(timeModeTab === "exact" && !parsedTime && !(showSingleTimeRange && (cur.startTime || cur.dueTime)) ? c.exactTimeLabel : timeSummaryText)}</span>
      </div>
      <div class="time-period-seg tp-seg-4">
        <button class="${timeModeTab === "allday" ? "active" : ""}" type="button" data-time-mode="allday">${escapeHtml(c.allDayLabel)}</button>
        <button class="${timeModeTab === "am" ? "active" : ""}" type="button" data-time-mode="am">${escapeHtml(c.amLabel)}</button>
        <button class="${timeModeTab === "pm" ? "active" : ""}" type="button" data-time-mode="pm">${escapeHtml(c.pmLabel)}</button>
        <button class="${timeModeTab === "exact" ? "active" : ""}" type="button" data-time-mode="exact">${escapeHtml(c.exactTimeLabel)}</button>
      </div>
      ${exactPanelHtml}
    </div>
    <div class="cal-footer-row">
      <div class="cal-repeat-inline">
        <label>${escapeHtml(c.repeatLabel)}</label>
        ${repeatBtnHtml}
      </div>
      <button class="btn-primary-sm" type="button" id="calDoneBtn">${escapeHtml(c.confirmOk)}</button>
    </div>
  `;

  pop.innerHTML = `
    <div class="range-mode-seg">
      <button class="${pickerMode === "single" ? "active" : ""}" type="button" data-picker-mode="single">${escapeHtml(c.modeSingle)}</button>
      <button class="${pickerMode === "range" ? "active" : ""}" type="button" data-picker-mode="range">${escapeHtml(c.modeRange)}</button>
    </div>

    ${endpointsHtml}
    ${quickBarHtml}

    <div class="cal-head">
      <button class="icon-btn" type="button" id="calPrev">‹</button>
      <span>${escapeHtml(c.monthHeader(calYear, calMonth))}</span>
      <button class="icon-btn" type="button" id="calNext">›</button>
    </div>

    <div class="cal-grid">
      ${c.weekdays.map((w) => `<span class="cal-dow">${escapeHtml(w)}</span>`).join("")}
      ${cells.join("")}
    </div>

    ${timeFieldsHtml}
  `;
}

function renderSubDraftChipsHtml(draft: SubtaskDraft, scope: "detailSub" | "inlineSub", addingTag: boolean): string {
  const c = L();
  const chips = draft.tags
    .map(
      (tg) =>
        `<span class="sub-tag-chip">#${escapeHtml(tg)}<button type="button" data-sub-del-tag="${escapeHtml(tg)}" data-sub-scope="${scope}" aria-label="${escapeHtml(c.deleteBtn)}">✕</button></span>`,
    )
    .join("");
  const tagInputId = scope === "detailSub" ? "detailSubTagInput" : "inlineSubTagInput";
  const tagBtnId = scope === "detailSub" ? "detailSubTagBtn" : "inlineSubTagBtn";
  const existingTags = Array.from(new Set(flattenTasks(state.tasks).flatMap((t) => t.tags))).filter(
    (tg) => !draft.tags.includes(tg),
  );
  const suggestionsHtml =
    addingTag && existingTags.length > 0
      ? `<div class="sub-tag-suggest">
          ${existingTags
            .slice(0, 8)
            .map(
              (tg) =>
                `<button type="button" class="sub-tag-sug-btn" data-sub-pick-tag="${escapeHtml(tg)}" data-sub-scope="${scope}">#${escapeHtml(tg)}</button>`,
            )
            .join("")}
        </div>`
      : "";
  return `${chips}${
    addingTag
      ? `<input class="sub-tag-input" id="${tagInputId}" data-sub-scope="${scope}" type="text" placeholder="${escapeHtml(c.subTagPlaceholder)}" />`
      : `<button class="soft-pill ${draft.tags.length > 0 ? "has-val" : ""}" id="${tagBtnId}" data-sub-open-tag="${scope}" type="button"># ${escapeHtml(c.tagBtnLabel)}</button>`
  }${suggestionsHtml}`;
}

function renderSubComposerToolsHtml(draft: SubtaskDraft, scope: "detailSub" | "inlineSub", addingTag: boolean): string {
  const c = L();
  const dateLabel = formatScheduleLabel(draft);
  const dateBtnId = scope === "detailSub" ? "detailSubDateBtn" : "inlineSubDateBtn";
  const prioBtnId = scope === "detailSub" ? "detailSubPrioBtn" : "inlineSubPrioBtn";
  const dotId = scope === "detailSub" ? "detailSubPrioDot" : "inlineSubPrioDot";
  const chipsWrapId = scope === "detailSub" ? "detailSubTagsWrap" : "inlineSubTagsWrap";
  return `
    <div class="sub-composer-tools">
      <button class="soft-pill ${dateLabel ? "has-val" : ""}" id="${dateBtnId}" data-sub-date="${scope}" type="button" title="${escapeHtml(c.setDateTime)}">
        ${IC.calendar}
        <span>${escapeHtml(dateLabel || c.dateTime)}</span>
      </button>
      <button class="soft-pill ${draft.priority < 3 ? "has-val" : ""}" id="${prioBtnId}" data-sub-prio="${scope}" type="button">
        <span class="list-dot" id="${dotId}" style="background:${PRIORITY_DOTS[draft.priority]}"></span>
        <span>${escapeHtml(c.priorityLabels[draft.priority])}</span>
      </button>
      <div class="sub-tags-wrap" id="${chipsWrapId}">
        ${renderSubDraftChipsHtml(draft, scope, addingTag)}
      </div>
    </div>
  `;
}

function hasSubDraftMeta(draft: SubtaskDraft): boolean {
  return Boolean(draft.startDate || draft.dueDate || draft.priority !== 2 || draft.tags.length > 0 || draft.repeat !== "none");
}

function syncSubComposerExpanded(): void {
  const composer = document.getElementById("detailSubComposer");
  if (!composer) return;
  const input = document.getElementById("detailNewSubInput") as HTMLInputElement | null;
  const hasText = Boolean(input?.value.trim());
  const dateOpen =
    datePickerTarget?.mode === "detailSub" &&
    Boolean(document.getElementById("datePopover")?.classList.contains("open"));
  const prioOpen =
    activeSelectAnchor?.id === "detailSubPrioBtn" &&
    Boolean(document.getElementById("selectPopover")?.classList.contains("open"));
  composer.classList.toggle(
    "expanded",
    hasText || hasSubDraftMeta(state.detailSubDraft) || state.addingDetailSubTag || dateOpen || prioOpen,
  );
}

function updateDetailSubComposerBadges(): void {
  const c = L();
  const dBtn = document.getElementById("detailSubDateBtn");
  if (dBtn) {
    const label = formatScheduleLabel(state.detailSubDraft);
    dBtn.classList.toggle("has-val", Boolean(label));
    const sp = dBtn.querySelector("span");
    if (sp) sp.textContent = label || c.dateTime;
  }
  const pBtn = document.getElementById("detailSubPrioBtn");
  if (pBtn) {
    pBtn.classList.toggle("has-val", state.detailSubDraft.priority < 3);
    const dot = document.getElementById("detailSubPrioDot");
    if (dot) dot.style.background = PRIORITY_DOTS[state.detailSubDraft.priority];
    const sp = pBtn.querySelector("span:last-child");
    if (sp) sp.textContent = c.priorityLabels[state.detailSubDraft.priority];
  }
  const tagsWrap = document.getElementById("detailSubTagsWrap");
  if (tagsWrap) {
    tagsWrap.innerHTML = renderSubDraftChipsHtml(state.detailSubDraft, "detailSub", state.addingDetailSubTag);
  }
  syncSubComposerExpanded();
}

function updateInlineSubComposerBadges(): void {
  const c = L();
  const dBtn = document.getElementById("inlineSubDateBtn");
  if (dBtn) {
    const label = formatScheduleLabel(state.inlineSubDraft);
    dBtn.classList.toggle("has-val", Boolean(label));
    const sp = dBtn.querySelector("span");
    if (sp) sp.textContent = label || c.dateTime;
  }
  const pBtn = document.getElementById("inlineSubPrioBtn");
  if (pBtn) {
    pBtn.classList.toggle("has-val", state.inlineSubDraft.priority < 3);
    const dot = document.getElementById("inlineSubPrioDot");
    if (dot) dot.style.background = PRIORITY_DOTS[state.inlineSubDraft.priority];
    const sp = pBtn.querySelector("span:last-child");
    if (sp) sp.textContent = c.priorityLabels[state.inlineSubDraft.priority];
  }
  const tagsWrap = document.getElementById("inlineSubTagsWrap");
  if (tagsWrap) {
    tagsWrap.innerHTML = renderSubDraftChipsHtml(state.inlineSubDraft, "inlineSub", state.addingInlineSubTag);
  }
}

function getSubDraft(scope: "detailSub" | "inlineSub"): SubtaskDraft {
  return scope === "detailSub" ? state.detailSubDraft : state.inlineSubDraft;
}

function updateSubDraftBadges(scope: "detailSub" | "inlineSub"): void {
  if (scope === "detailSub") updateDetailSubComposerBadges();
  else updateInlineSubComposerBadges();
}

function setSubAddingTag(scope: "detailSub" | "inlineSub", adding: boolean): void {
  if (scope === "detailSub") state.addingDetailSubTag = adding;
  else state.addingInlineSubTag = adding;
  updateSubDraftBadges(scope);
  if (adding) {
    const inputId = scope === "detailSub" ? "detailSubTagInput" : "inlineSubTagInput";
    (document.getElementById(inputId) as HTMLInputElement | null)?.focus();
  }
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

function hasS3Credentials(cfg = state.mediaCfg): boolean {
  return Boolean(
    cfg.s3Endpoint.trim() &&
      cfg.s3Bucket.trim() &&
      cfg.s3AccessKey.trim() &&
      cfg.s3SecretKey.trim(),
  );
}

function isMediaS3Configured(cfg = state.mediaCfg, syncCfg = state.syncCfg): boolean {
  return (cfg.mediaProvider === "s3" || syncCfg.syncProvider === "s3") && hasS3Credentials(cfg);
}

function buildS3UrlPreview(cfg: MediaConfig): string {
  const prefix = cfg.s3Prefix
    .trim()
    .replace(/\\/g, "/")
    .split("/")
    .map((s) => s.trim())
    .filter((s) => s && s !== "." && s !== "..")
    .join("/");
  const key = prefix ? `${prefix}/images/img-example.webp` : "images/img-example.webp";
  const pub = cfg.s3PublicBaseUrl.trim().replace(/\/+$/, "");
  if (pub) {
    const base = /^https?:\/\//i.test(pub) ? pub : `https://${pub}`;
    return `${base}/${key}`;
  }
  const ep = cfg.s3Endpoint.trim().replace(/\/+$/, "");
  const bucket = cfg.s3Bucket.trim() || "<bucket>";
  if (!ep) return `https://${bucket}.example.com/${key}`;
  const withProto = /^https?:\/\//i.test(ep) ? ep : `https://${ep}`;
  try {
    const u = new URL(withProto);
    const basePath = u.pathname.replace(/\/+$/, "");
    if (cfg.s3ForcePathStyle) return `${u.origin}${basePath}/${bucket}/${key}`;
    const host = u.host.toLowerCase().startsWith(`${bucket.toLowerCase()}.`)
      ? u.host
      : `${bucket}.${u.host}`;
    return `${u.protocol}//${host}${basePath}/${key}`;
  } catch {
    return `${withProto}/${key}`;
  }
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.pointerEvents = "none";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

const mediaUploadInFlight = new Map<string, Promise<string>>();

async function uploadImageMetaToS3(
  task: TodoNode,
  meta: TodoNode["images"][number],
): Promise<string> {
  if (meta.url) return meta.url;
  const existing = mediaUploadInFlight.get(meta.id);
  if (existing) return existing;

  const work = (async () => {
    const rec = await getImageBlob(meta.id);
    const base64 = rec ? await blobToBase64(rec.blob) : undefined;
    const res = await window.mcode.plugin.request<{
      ok: boolean;
      id: string;
      url: string;
      storageKey: string;
      provider: string;
    }>("media.upload", {
      image: {
        id: meta.id,
        name: meta.name,
        mimeType: rec?.mimeType || meta.mimeType,
        ...(base64 ? { base64 } : {}),
      },
    });
    if (!res?.url) throw new Error(state.locale === "zh" ? "图床未返回有效链接" : "Upload returned no URL");

    // Re-resolve live task node in case user edited/re-merged during upload.
    const live = findTaskWithPath(task.id, state.tasks)?.task ?? task;
    const liveMeta = live.images.find((im) => im.id === meta.id) ?? meta;
    liveMeta.url = res.url;
    liveMeta.storageKey = res.storageKey;
    liveMeta.provider = res.provider || "s3";
    live.updatedAt = Date.now();
    await persistNow();

    if (document.getElementById("readerModalMask")?.classList.contains("open") && state.selectedId === live.id) {
      const prev = document.getElementById("readerPreview");
      if (prev) prev.innerHTML = renderTaskNotesPreview(live);
      hydrateVisibleImages();
    } else if (state.selectedId === live.id) {
      const footer = document.getElementById("notesEditImgFooter");
      if (footer) {
        footer.innerHTML = renderNotesImgStrip(live.images, true);
        hydrateVisibleImages();
      } else {
        renderDetail({ preserveFocus: true });
      }
    }
    return res.url;
  })();

  mediaUploadInFlight.set(meta.id, work);
  try {
    return await work;
  } finally {
    mediaUploadInFlight.delete(meta.id);
  }
}

async function copyImageUrlWithAutoUpload(imgId: string): Promise<void> {
  const zh = state.locale === "zh";
  const found = state.selectedId ? findTaskWithPath(state.selectedId, state.tasks) : null;
  if (!found) return;
  const meta = found.task.images.find((im) => im.id === imgId);
  if (!meta) return;

  let url = meta.url || "";
  if (!url) {
    if (!isMediaS3Configured()) {
      showToast(zh ? "请先在「同步与图床设置」中配置 S3 对象存储" : "Configure S3 storage first");
      openSyncModal(state.syncCfg.syncProvider === "s3" ? "sync" : "media");
      return;
    }
    showToast(zh ? "正在上传到 S3 图床…" : "Uploading to S3…");
    try {
      url = await uploadImageMetaToS3(found.task, meta);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showToast(zh ? `上传失败：${msg}` : `Upload failed: ${msg}`);
      return;
    }
  }

  const copied = await copyTextToClipboard(url);
  if (copied) {
    showToast(zh ? "外链已复制，可直接发到钉钉" : "Public URL copied");
  } else {
    showToast(url);
  }

  // Refresh lightbox button label if open on the same image
  if (document.getElementById("lightboxMask")?.classList.contains("open")) {
    const lbCopyBtn = document.getElementById("lbCopyUrl");
    if (lbCopyBtn) lbCopyBtn.textContent = zh ? "复制链接" : "Copy URL";
  }
}

async function addImagesToSelectedTask(fileList: FileList | File[]): Promise<void> {
  const found = state.selectedId ? findTaskWithPath(state.selectedId, state.tasks) : null;
  if (!found) return;
  const files = Array.from(fileList).filter((f) => f.type.startsWith("image/"));
  if (files.length === 0) return;

  let added = 0;
  const addedMetas: TodoNode["images"] = [];
  for (const file of files) {
    try {
      const meta = await processAndStoreImage(file);
      found.task.images.push(meta);
      addedMetas.push(meta);
      added++;
    } catch (err) {
      window.mcode.log.error(`Failed to store image: ${String(err)}`);
    }
  }
  if (added === 0) return;

  const scheduleAutoUpload = () => {
    // When S3 sync is active with auto-sync, runCloudSync uploads the binary & backfills URL.
    if (state.syncCfg.syncProvider === "s3" && state.syncCfg.syncAuto && isSyncConfigured()) {
      return;
    }
    if (state.mediaCfg.mediaUploadMode !== "auto" || !isMediaS3Configured()) return;
    const zh = state.locale === "zh";
    void (async () => {
      let okCount = 0;
      let lastErr = "";
      for (const meta of addedMetas) {
        try {
          await uploadImageMetaToS3(found.task, meta);
          okCount++;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
          window.mcode.log.warn(`Auto-upload image ${meta.id} failed: ${lastErr}`);
        }
      }
      if (okCount === addedMetas.length) {
        showToast(zh ? `已自动上传 ${okCount} 张图到 S3` : `Uploaded ${okCount} image(s) to S3`);
      } else if (lastErr) {
        showToast(zh ? `部分图片自动上传失败：${lastErr}` : `Auto-upload failed: ${lastErr}`);
      }
    })();
  };

  const readerOpen = Boolean(document.getElementById("readerModalMask")?.classList.contains("open"));
  const detailTa =
    !readerOpen && state.notesMode === "edit"
      ? (document.getElementById("detailNotesInput") as HTMLTextAreaElement | null)
      : null;

  if (readerOpen) {
    const prev = document.getElementById("readerPreview");
    if (prev) prev.innerHTML = renderTaskNotesPreview(found.task);
    found.task.updatedAt = Date.now();
    await persistNow();
    renderNav();
    renderTaskList();
    hydrateVisibleImages();
    showToast(L().toastImgAdded(added));
    scheduleAutoUpload();
    return;
  }

  if (detailTa) {
    const footer = document.getElementById("notesEditImgFooter");
    if (footer) footer.innerHTML = renderNotesImgStrip(found.task.images, true);
    found.task.updatedAt = Date.now();
    await persistNow();
    renderNav();
    renderTaskList();
    hydrateVisibleImages();
    detailTa.focus();
    showToast(L().toastImgAdded(added));
    scheduleAutoUpload();
    return;
  }

  // Preview mode: images are rendered directly in the attachment strip.
  found.task.updatedAt = Date.now();
  await persistNow();
  renderAll();
  showToast(L().toastImgAdded(added));
  scheduleAutoUpload();
}

async function openLightboxById(imgId: string): Promise<void> {
  const found = state.selectedId ? findTaskWithPath(state.selectedId, state.tasks) : null;
  if (!found) return;
  const idx = found.task.images.findIndex((im) => im.id === imgId);
  if (idx >= 0) await openLightbox(idx);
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
  const uploadedTag = meta.url ? (state.locale === "zh" ? " · 已上传外链" : " · Uploaded") : "";
  capEl.textContent = `${meta.name} (${formatBytes(meta.sizeBytes)}${dim}${uploadedTag}) · ${lbIndex + 1}/${imgs.length}`;
  const lbCopyBtn = document.getElementById("lbCopyUrl");
  if (lbCopyBtn) {
    lbCopyBtn.textContent = meta.url
      ? state.locale === "zh"
        ? "复制链接"
        : "Copy URL"
      : state.locale === "zh"
        ? "上传并复制链接"
        : "Upload & Copy URL";
  }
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
  prev.innerHTML = renderTaskNotesPreview(found.task);
  mask.classList.add("open");
  hydrateVisibleImages();
  scheduleUiSessionSave();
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
    done: Boolean(opts?.done) || opts?.status === "done",
    status: opts?.done || opts?.status === "done" ? "done" : opts?.status === "in_progress" ? "in_progress" : "todo",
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
    status: state.activeNav === "in_progress" ? "in_progress" : "todo",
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

function addSubtaskTo(parentId: string, title: string, draft?: SubtaskDraft): void {
  const trimmed = title.trim();
  if (!trimmed) return;
  const found = findTaskWithPath(parentId, state.tasks);
  if (!found) return;
  const d = draft ?? createEmptySubDraft();
  const kid = createTaskNode(trimmed, {
    listId: found.task.listId,
    projectId: found.task.projectId,
    priority: d.priority,
    startDate: d.startDate,
    startTime: d.startDate ? d.startTime : "",
    dueDate: d.dueDate,
    dueTime: d.dueDate ? d.dueTime : "",
    repeat: d.repeat,
    tags: d.tags,
  });
  found.task.children.push(kid);
  found.task.updatedAt = Date.now();
  state.expandedIds.add(parentId);
  schedulePersist();
  renderAll();
  showToast(L().toastSubCreated);
}

function setTaskStatus(id: string, targetStatus: TaskStatus): void {
  const found = findTaskWithPath(id, state.tasks);
  if (!found) return;
  const t = found.task;
  const current = getTaskStatus(t);
  if (targetStatus === current) return;

  if (targetStatus === "done" && !t.done && t.repeat !== "none") {
    const next = advanceScheduleForRepeat(t.startDate, t.dueDate, t.repeat);
    t.startDate = next.startDate;
    t.dueDate = next.dueDate;
    t.status = "todo";
    t.done = false;
    delete t.completedAt;
    t.updatedAt = Date.now();
    schedulePersist();
    renderAll();
    showToast(L().toastRepeated(formatScheduleLabel(t)));
    return;
  }

  t.status = targetStatus;
  t.done = targetStatus === "done";
  if (t.done) t.completedAt = Date.now();
  else delete t.completedAt;
  t.updatedAt = Date.now();
  schedulePersist();
  renderAll();
  if (targetStatus === "in_progress") showToast(L().toastInProgress);
  else if (targetStatus === "done") showToast(L().toastDone);
  else if (current === "done") showToast(L().toastReopened);
}

function toggleTaskDone(id: string): void {
  const found = findTaskWithPath(id, state.tasks);
  if (!found) return;
  const next = nextTaskStatus(getTaskStatus(found.task));
  setTaskStatus(id, next);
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
      if (document.documentElement.dataset.layout === "sidebar") {
        if (!parentId) {
          resetDetailDrawerStack();
          setDetailDrawerOpen(false);
        } else if (detailReturnStack.length > 0) {
          schedulePersist();
          closeOrPopDetailDrawer();
          showToast(L().toastDeleted, { node: removed, parentId, index: idx });
          return;
        }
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
  if (document.documentElement.dataset.layout === "sidebar") {
    if (!parentId) {
      renderAll();
      resetDetailDrawerStack();
      setDetailDrawerOpen(false);
    } else if (detailReturnStack.length > 0) {
      closeOrPopDetailDrawer();
    } else {
      renderAll();
    }
  } else {
    renderAll();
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

/* ── Cloud Sync Engine & Configuration Modal (Local / Nutstore WebDAV / S3) ── */

const SYNC_UPLOADED_IMGS_KEY = "mcode-todos-synced-images";
const NUTSTORE_SAFETY_URL = "https://www.jianguoyun.com/d/home#/safety";

function uploadedImagesStorageKey(cfg = state.syncCfg, mCfg = state.mediaCfg): string {
  if (cfg.syncProvider === "s3") {
    const bucket = mCfg.s3Bucket.trim() || "default";
    const prefix = mCfg.s3Prefix.trim().replace(/^\/+|\/+$/g, "") || "root";
    return `${SYNC_UPLOADED_IMGS_KEY}:s3:${bucket}:${prefix}`;
  }
  return SYNC_UPLOADED_IMGS_KEY;
}

function loadUploadedImageSet(storageKey = uploadedImagesStorageKey()): Set<string> {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (raw) {
      const arr = JSON.parse(raw) as unknown;
      if (Array.isArray(arr)) return new Set(arr.map(String));
    }
  } catch {
    // ignore
  }
  return new Set();
}

function saveUploadedImageSet(set: Set<string>, storageKey = uploadedImagesStorageKey()): void {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(Array.from(set)));
  } catch {
    // ignore
  }
}

function isSyncConfigured(cfg = state.syncCfg, mCfg = state.mediaCfg): boolean {
  if (cfg.syncProvider === "nutstore") {
    return Boolean(cfg.nutstoreUsername.trim() && cfg.nutstorePassword.trim());
  }
  if (cfg.syncProvider === "s3") {
    return hasS3Credentials(mCfg);
  }
  return false;
}

function syncProviderDisplayName(provider: SyncProvider, zh: boolean): string {
  if (provider === "s3") return zh ? "S3 对象存储" : "S3 Storage";
  if (provider === "nutstore") return zh ? "坚果云" : "Nutstore";
  return zh ? "仅本地" : "Local";
}

function formatSyncTime(ts: number): string {
  if (!ts) return "";
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

function updateSyncStatusButton(): void {
  const btn = document.getElementById("syncStatusBtn");
  const brandSync = document.getElementById("navBrandSync");
  const c = L();
  const zh = state.locale === "zh";
  const provName = syncProviderDisplayName(state.syncCfg.syncProvider, zh);
  const phase: SyncPhase =
    state.syncCfg.syncProvider === "local"
      ? "local"
      : state.syncPhase === "local"
        ? isSyncConfigured()
          ? "idle"
          : "local"
        : state.syncPhase;

  let title = "";
  let shortText = c.syncShortLocal;
  if (phase === "local") {
    title = zh ? "数据同步：仅本地（点击配置坚果云或 S3 同步）" : "Sync: Local only (click to configure)";
    shortText = c.syncShortLocal;
  } else if (phase === "syncing") {
    title = zh ? `正在同步至${provName}…` : `Syncing with ${provName}…`;
    shortText = c.syncShortSyncing;
  } else if (phase === "synced") {
    const tm = formatSyncTime(state.lastSyncedAt);
    title = zh ? `已同步至${provName}${tm ? ` (${tm})` : ""}` : `Synced with ${provName}${tm ? ` (${tm})` : ""}`;
    shortText = c.syncShortSynced;
  } else if (phase === "error") {
    title = zh ? `同步失败：${state.syncError}` : `Sync error: ${state.syncError}`;
    shortText = c.syncShortError;
  } else {
    title = zh ? `${provName}同步已启用（点击设置或立即同步）` : `${provName} sync ready`;
    shortText = c.syncShortIdle;
  }

  if (btn) {
    btn.dataset.syncState = phase;
    btn.title = title;
  }
  if (brandSync) {
    brandSync.dataset.syncState = phase;
    brandSync.title = title;
    const textEl = brandSync.querySelector(".nav-brand-sync-text");
    if (textEl) textEl.textContent = shortText;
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

function patchImageMetaInTree(
  tasks: TodoNode[],
  imgId: string,
  patch: Partial<Pick<TodoNode["images"][number], "url" | "storageKey" | "provider">>,
): boolean {
  let changed = false;
  const now = Date.now();
  const walk = (nodes: TodoNode[]) => {
    for (const node of nodes) {
      let touchedNode = false;
      for (const im of node.images) {
        if (im.id !== imgId) continue;
        if (
          (patch.url && im.url !== patch.url) ||
          (patch.storageKey && im.storageKey !== patch.storageKey) ||
          (patch.provider && im.provider !== patch.provider)
        ) {
          if (patch.url) im.url = patch.url;
          if (patch.storageKey) im.storageKey = patch.storageKey;
          if (patch.provider) im.provider = patch.provider;
          touchedNode = true;
          changed = true;
        }
      }
      if (touchedNode) node.updatedAt = now;
      if (node.children.length > 0) walk(node.children);
    }
  };
  walk(tasks);
  return changed;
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
    const activeProvider = state.syncCfg.syncProvider;
    const isS3Sync = activeProvider === "s3";
    const uploadedKey = uploadedImagesStorageKey();
    state.syncPhase = "syncing";
    state.syncError = "";
    updateSyncStatusButton();
    if (document.getElementById("syncModalMask")?.classList.contains("open")) renderSyncModal();

    try {
      const pullRes = await window.mcode.plugin.request<{ payload: RemoteTodosPayload | null }>(
        "sync.pull",
      );
      const remote = pullRes?.payload ?? null;
      const seqAtMerge = localMutationSeq;
      const localPayload = toRemotePayload();

      const merged = mergeRemotePayloads(localPayload, remote);
      const mergedImgIds = Array.from(new Set(collectAllImageIds(merged.tasks)));
      const imgMetaById = new Map<string, TodoNode["images"][number]>();
      for (const task of flattenTasks(merged.tasks)) {
        for (const im of task.images) {
          if (!imgMetaById.has(im.id)) imgMetaById.set(im.id, im);
        }
      }
      const localImgKeys = new Set(await listStoredImageIds());
      const uploadedSet = loadUploadedImageSet(uploadedKey);

      for (const imgId of mergedImgIds) {
        const meta = imgMetaById.get(imgId);
        const alreadyOnS3 = isS3Sync && Boolean(meta?.provider === "s3" && meta?.url && meta?.storageKey);
        if (localImgKeys.has(imgId) && !uploadedSet.has(imgId) && !alreadyOnS3) {
          const rec = await getImageBlob(imgId);
          if (rec) {
            const base64 = await blobToBase64(rec.blob);
            const upRes = await window.mcode.plugin.request<{
              ok?: boolean;
              url?: string;
              storageKey?: string;
              provider?: string;
            }>("sync.uploadImage", {
              image: { id: rec.id, mimeType: rec.mimeType, name: rec.name, base64 },
            });
            if (isS3Sync && upRes?.url) {
              patchImageMetaInTree(merged.tasks, imgId, {
                url: upRes.url,
                storageKey: upRes.storageKey,
                provider: upRes.provider || "s3",
              });
            }
            uploadedSet.add(imgId);
          }
        } else if (alreadyOnS3) {
          uploadedSet.add(imgId);
        }
      }

      for (const imgId of mergedImgIds) {
        if (!localImgKeys.has(imgId)) {
          const hint = imgMetaById.get(imgId);
          const dl = await window.mcode.plugin.request<{
            image: {
              id: string;
              mimeType: string;
              name: string;
              base64: string;
              url?: string;
              storageKey?: string;
              provider?: string;
            } | null;
          }>("sync.downloadImage", {
            imageId: imgId,
            ...(hint
              ? { imageMeta: { storageKey: hint.storageKey, mimeType: hint.mimeType, name: hint.name, url: hint.url } }
              : {}),
          });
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
            if (isS3Sync && dl.image.url && !hint?.url) {
              patchImageMetaInTree(merged.tasks, imgId, {
                url: dl.image.url,
                storageKey: dl.image.storageKey,
                provider: dl.image.provider || "s3",
              });
            }
            uploadedSet.add(imgId);
          }
        }
      }
      saveUploadedImageSet(uploadedSet, uploadedKey);

      await window.mcode.plugin.request("sync.push", { payload: merged });

      // If the user kept typing during the async WebDAV round-trip, re-merge
      // against live local state so zero keystrokes are overwritten.
      const editedDuringSync = localMutationSeq !== seqAtMerge;
      const livePayload = editedDuringSync ? toRemotePayload() : localPayload;
      const finalMerged = editedDuringSync ? mergeRemotePayloads(livePayload, merged) : merged;
      const dataChanged = hasPayloadDataChanged(livePayload, finalMerged);

      state.lastSyncedAt = Date.now();
      state.syncPhase = "synced";
      state.syncError = "";

      if (dataChanged) {
        state.tasks = finalMerged.tasks;
        state.lists = finalMerged.lists;
        state.sortBy = finalMerged.sortBy;
        state.tombstones = finalMerged.tombstones;
        await persistNow(false, true);
        renderAll({ preserveFocus: true });
      } else {
        // Nothing changed locally vs merged: persist only lastSyncedAt without
        // disturbing the worker push sequence or tearing down focused inputs.
        await persistNow(false, false);
      }
      if (editedDuringSync) scheduleAutoSync();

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

/* ── Sync & Media Host Configuration Modal ── */

let syncModalTab: "sync" | "media" = "sync";
let syncDraft: SyncConfig | null = null;
let mediaDraft: MediaConfig | null = null;
let syncBusyMsg = "";
let mediaBusyMsg = "";
let mediaError = "";
let mediaTestDetail = "";
let showNutstoreGuide = true;
let showSyncPassword = false;
let showS3Secret = false;

function openSyncModal(initialTab: "sync" | "media" = "sync"): void {
  syncModalTab = initialTab;
  syncDraft = { ...state.syncCfg };
  mediaDraft = { ...state.mediaCfg };
  syncBusyMsg = "";
  mediaBusyMsg = "";
  mediaError = "";
  mediaTestDetail = "";
  showNutstoreGuide = !syncDraft.nutstorePassword.trim();
  showSyncPassword = false;
  showS3Secret = false;
  renderSyncModal();
  document.getElementById("syncModalMask")?.classList.add("open");
}

function closeSyncModal(): void {
  syncDraft = null;
  mediaDraft = null;
  showSyncPassword = false;
  showS3Secret = false;
  mediaError = "";
  mediaTestDetail = "";
  document.getElementById("syncModalMask")?.classList.remove("open");
}

function readDraftInputsIntoSyncDraft(): void {
  const val = (id: string) =>
    (document.getElementById(id) as HTMLInputElement | null)?.value ?? "";
  const chk = (id: string) =>
    Boolean((document.getElementById(id) as HTMLInputElement | null)?.checked);

  if (syncDraft) {
    if (document.getElementById("syncNutstoreUserInput")) {
      syncDraft.nutstoreUsername = val("syncNutstoreUserInput").trim();
    }
    if (document.getElementById("syncNutstorePassInput")) {
      syncDraft.nutstorePassword = val("syncNutstorePassInput").trim();
    }
    if (document.getElementById("syncAutoCheckbox")) {
      syncDraft.syncAuto = chk("syncAutoCheckbox");
    }
  }

  if (mediaDraft) {
    if (document.getElementById("s3EndpointInput")) {
      mediaDraft.s3Endpoint = val("s3EndpointInput").trim();
    }
    if (document.getElementById("s3RegionInput")) {
      mediaDraft.s3Region = val("s3RegionInput").trim();
    }
    if (document.getElementById("s3BucketInput")) {
      mediaDraft.s3Bucket = val("s3BucketInput").trim();
    }
    if (document.getElementById("s3AccessKeyInput")) {
      mediaDraft.s3AccessKey = val("s3AccessKeyInput").trim();
    }
    if (document.getElementById("s3SecretKeyInput")) {
      mediaDraft.s3SecretKey = val("s3SecretKeyInput").trim();
    }
    if (document.getElementById("s3PublicBaseUrlInput")) {
      mediaDraft.s3PublicBaseUrl = val("s3PublicBaseUrlInput").trim();
    }
    if (document.getElementById("s3PrefixInput")) {
      mediaDraft.s3Prefix = val("s3PrefixInput").trim();
    }
    if (document.getElementById("s3ForcePathStyleCheckbox")) {
      mediaDraft.s3ForcePathStyle = chk("s3ForcePathStyleCheckbox");
    }
  }
}

async function persistSyncConfig(cfg: SyncConfig): Promise<void> {
  state.syncCfg = { ...cfg };
  await window.mcode.settings.set({
    syncProvider: cfg.syncProvider,
    syncAuto: cfg.syncAuto,
    nutstoreUsername: cfg.nutstoreUsername,
    nutstorePassword: cfg.nutstorePassword,
  });
  state.syncPhase = cfg.syncProvider === "local" ? "local" : isSyncConfigured(cfg) ? "idle" : "local";
  state.syncError = "";
  updateSyncStatusButton();
}

async function persistMediaConfig(cfg: MediaConfig): Promise<void> {
  state.mediaCfg = { ...cfg };
  await window.mcode.settings.set({
    mediaProvider: cfg.mediaProvider,
    mediaUploadMode: cfg.mediaUploadMode,
    s3Preset: cfg.s3Preset,
    s3Endpoint: cfg.s3Endpoint,
    s3Region: cfg.s3Region,
    s3Bucket: cfg.s3Bucket,
    s3AccessKey: cfg.s3AccessKey,
    s3SecretKey: cfg.s3SecretKey,
    s3PublicBaseUrl: cfg.s3PublicBaseUrl,
    s3Prefix: cfg.s3Prefix,
    s3ForcePathStyle: cfg.s3ForcePathStyle,
  });
}

function renderS3FieldsBlock(
  draft: MediaConfig,
  zh: boolean,
  opts: { showUploadMode: boolean; showSyncAuto?: boolean; syncAutoChecked?: boolean },
): string {
  const presetInfo = S3_PRESETS[draft.s3Preset] ?? S3_PRESETS.r2;
  return `
      <div class="sync-field">
        <label class="sync-field-label"><span>${zh ? "服务商预设" : "Provider Preset"}</span></label>
        <div class="s3-preset-row">
          ${(Object.keys(S3_PRESETS) as S3Preset[])
            .map(
              (key) => `
            <button class="s3-preset-chip ${draft.s3Preset === key ? "active" : ""}" data-s3-preset="${key}" type="button">
              ${escapeHtml(zh ? S3_PRESETS[key].label.zh : S3_PRESETS[key].label.en)}
            </button>`,
            )
            .join("")}
        </div>
      </div>

      <div class="sync-field">
        <label class="sync-field-label">
          <span>Endpoint</span>
          <span style="font-weight:400;color:var(--content-subtle)">${zh ? "S3 API 地址（支持 http/https）" : "S3 API endpoint"}</span>
        </label>
        <input class="sync-input" id="s3EndpointInput" type="text" placeholder="${escapeHtml(presetInfo.endpointHint)}" value="${escapeHtml(draft.s3Endpoint)}" />
      </div>

      <div class="sync-field-grid">
        <div class="sync-field">
          <label class="sync-field-label"><span>Bucket</span></label>
          <input class="sync-input" id="s3BucketInput" type="text" placeholder="my-todos-bucket" value="${escapeHtml(draft.s3Bucket)}" />
        </div>
        <div class="sync-field">
          <label class="sync-field-label"><span>Region</span></label>
          <input class="sync-input" id="s3RegionInput" type="text" placeholder="${escapeHtml(presetInfo.regionHint)}" value="${escapeHtml(draft.s3Region)}" />
        </div>
      </div>

      <div class="sync-field-grid">
        <div class="sync-field">
          <label class="sync-field-label"><span>Access Key ID</span></label>
          <input class="sync-input" id="s3AccessKeyInput" type="text" autocomplete="off" placeholder="AKIA..." value="${escapeHtml(draft.s3AccessKey)}" />
        </div>
        <div class="sync-field">
          <label class="sync-field-label"><span>Secret Access Key</span></label>
          <div class="sync-pass-wrap">
            <input class="sync-input" id="s3SecretKeyInput" type="${showS3Secret ? "text" : "password"}" autocomplete="off" placeholder="${zh ? "粘贴 Secret Key" : "Paste secret key"}" value="${escapeHtml(draft.s3SecretKey)}" />
            <button class="sync-pass-toggle" id="toggleS3SecretBtn" type="button" title="${zh ? (showS3Secret ? "隐藏密钥" : "显示密钥") : showS3Secret ? "Hide" : "Show"}">${showS3Secret ? IC.eyeOff : IC.eye}</button>
          </div>
        </div>
      </div>

      <div class="sync-field">
        <label class="sync-field-label">
          <span>${zh ? "公网访问域名（Public Base URL）" : "Public Base URL"}</span>
          <span style="font-weight:400;color:var(--content-subtle)">${zh ? "给钉钉访问的直链前缀（可选）" : "Optional CDN domain"}</span>
        </label>
        <input class="sync-input" id="s3PublicBaseUrlInput" type="text" placeholder="${escapeHtml(presetInfo.publicHint)}" value="${escapeHtml(draft.s3PublicBaseUrl)}" />
      </div>

      ${
        opts.showUploadMode
          ? `<div class="sync-field-grid">
        <div class="sync-field">
          <label class="sync-field-label"><span>${zh ? "路径前缀（Prefix）" : "Key Prefix"}</span></label>
          <input class="sync-input" id="s3PrefixInput" type="text" placeholder="mcode-todos" value="${escapeHtml(draft.s3Prefix)}" />
        </div>
        <div class="sync-field">
          <label class="sync-field-label"><span>${zh ? "上传时机" : "Upload Mode"}</span></label>
          <div class="sync-mode-grid two-col">
            <button class="sync-mode-card ${draft.mediaUploadMode === "onDemand" ? "active" : ""}" data-media-upload-mode="onDemand" type="button" style="padding:6px 8px">
              <span class="sync-mode-name" style="font-size:11.5px">${zh ? "按需上传" : "On Demand"}</span>
            </button>
            <button class="sync-mode-card ${draft.mediaUploadMode === "auto" ? "active" : ""}" data-media-upload-mode="auto" type="button" style="padding:6px 8px">
              <span class="sync-mode-name" style="font-size:11.5px">${zh ? "自动上传" : "Auto"}</span>
            </button>
          </div>
        </div>
      </div>`
          : `<div class="sync-field">
        <label class="sync-field-label"><span>${zh ? "路径前缀（Prefix）" : "Key Prefix"}</span></label>
        <input class="sync-input" id="s3PrefixInput" type="text" placeholder="mcode-todos" value="${escapeHtml(draft.s3Prefix)}" />
      </div>`
      }

      <label class="sync-check-row">
        <span>${zh ? "使用 Path-Style 访问（MinIO / 部分自建 S3 需开启）" : "Use path-style addressing (MinIO / self-hosted)"}</span>
        <input id="s3ForcePathStyleCheckbox" type="checkbox" ${draft.s3ForcePathStyle ? "checked" : ""} />
      </label>

      ${
        opts.showSyncAuto
          ? `<label class="sync-check-row">
        <span>${zh ? "数据变更及切回窗口时自动同步（含图片）" : "Auto-sync tasks & images on changes & focus"}</span>
        <input id="syncAutoCheckbox" type="checkbox" ${opts.syncAutoChecked ? "checked" : ""} />
      </label>`
          : ""
      }

      <div class="s3-url-preview">${escapeHtml(zh ? "图片外链示例：" : "Sample URL: ")}${escapeHtml(buildS3UrlPreview(draft))}</div>
      ${mediaTestDetail ? `<div class="sync-info-box" style="border-color:var(--success);color:var(--success)">${escapeHtml(mediaTestDetail)}</div>` : ""}`;
}

function renderMediaConfigBody(draft: MediaConfig, syncProvider: SyncProvider, zh: boolean): string {
  if (syncProvider === "s3") {
    return `
      <div class="sync-info-box">
        ${
          zh
            ? `当前已选择 <b>S3 兼容对象存储</b> 作为云端同步方案：任务数据（<code style="font-size:11px">mcode-todos-snapshot.json</code>）与图片（<code style="font-size:11px">images/&lt;id&gt;.&lt;ext&gt;</code>）都会同步至同一 Bucket，且图片同步后会自动回填公网直链，<b>无需重复配置</b>。<div style="margin-top:8px"><button class="btn-secondary-sm" data-goto-sync-s3="1" type="button">前往修改 S3 配置</button></div>`
            : `<b>S3-compatible storage</b> is already active as your cloud sync provider. Both tasks and binary images sync to the same bucket and get public URLs automatically.<div style="margin-top:8px"><button class="btn-secondary-sm" data-goto-sync-s3="1" type="button">Edit S3 Sync Settings</button></div>`
        }
      </div>
      <div class="s3-url-preview">${escapeHtml(zh ? "当前外链示例：" : "Sample URL: ")}${escapeHtml(buildS3UrlPreview(draft))}</div>`;
  }

  const isS3 = draft.mediaProvider === "s3";

  const modeCards = [
    {
      id: "none",
      name: zh ? "停用（仅本地）" : "Disabled",
      desc: zh ? "图片仅保存在本地，不生成公网链接" : "Keep images local only",
    },
    {
      id: "s3",
      name: zh ? "独立 S3 图床" : "Standalone S3",
      desc: zh ? "仅图片外链走 S3（同步仍保持当前方案）" : "Use S3 for image links only",
    },
  ];

  const body = !isS3
    ? `
      <div class="sync-info-box">
        ${
          zh
            ? "如果你正在使用「仅本地」或「坚果云」同步，可以在这里单独启用 S3 图床生成外链；也可以直接切回「云端同步」选择 <b>S3 对象存储</b>，一站式同步任务和图片。"
            : "You can enable S3 just for image links while keeping Local or Nutstore sync, or switch Cloud Sync directly to <b>S3 Storage</b> for all-in-one sync."
        }
      </div>`
    : renderS3FieldsBlock(draft, zh, { showUploadMode: true });

  return `
    <div class="sync-mode-grid two-col">
      ${modeCards
        .map((m) => {
          const active = m.id === "none" ? !isS3 : isS3;
          return `
        <button class="sync-mode-card ${active ? "active" : ""}" data-media-provider="${m.id}" type="button">
          <span class="sync-mode-name">${escapeHtml(m.name)}</span>
          <span class="sync-mode-desc">${escapeHtml(m.desc)}</span>
        </button>`;
        })
        .join("")}
    </div>
    ${body}
    ${mediaError && isS3 ? `<div class="sync-error-banner">${escapeHtml(mediaError)}</div>` : ""}
  `;
}

function renderSyncModal(): void {
  const card = document.getElementById("syncModalCard");
  if (!card) return;
  const draft = syncDraft ?? state.syncCfg;
  const mDraft = mediaDraft ?? state.mediaCfg;
  const zh = state.locale === "zh";

  const isMediaTab = syncModalTab === "media";
  const isMediaS3 = mDraft.mediaProvider === "s3" || draft.syncProvider === "s3";

  const pillCls = isMediaTab
    ? mediaError
      ? "error"
      : isMediaS3Configured(mDraft, draft)
        ? "synced"
        : ""
    : state.syncPhase === "synced"
      ? "synced"
      : state.syncPhase === "syncing"
        ? "syncing"
        : state.syncPhase === "error"
          ? "error"
          : "";
  const pillText = isMediaTab
    ? mediaBusyMsg ||
      (draft.syncProvider === "s3"
        ? zh
          ? "复用 S3 同步"
          : "Uses S3 Sync"
        : isMediaS3
          ? isMediaS3Configured(mDraft, draft)
            ? zh
              ? "S3 已就绪"
              : "S3 Ready"
            : zh
              ? "待配置"
              : "Incomplete"
          : zh
            ? "未启用"
            : "Disabled")
    : syncBusyMsg ||
      (state.syncPhase === "local"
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
                : "Ready");

  const isCloud = draft.syncProvider !== "local";
  const topModeCards: Array<{ id: SyncProvider; name: string; desc: string }> = [
    {
      id: "local",
      name: zh ? "仅本地（默认）" : "Local Only",
      desc: zh ? "数据仅存本机，零网络请求" : "Stored locally on this device",
    },
    {
      id: "nutstore",
      name: zh ? "坚果云同步" : "Nutstore WebDAV",
      desc: zh ? "国内直连稳定，账号+应用密码" : "Sync via Nutstore WebDAV",
    },
    {
      id: "s3",
      name: zh ? "S3 对象存储" : "S3 Storage",
      desc: zh ? "同步任务与图片并生成外链" : "Tasks, images & public URLs",
    },
  ];

  const providerBody =
    draft.syncProvider === "local"
      ? `
      <div class="sync-info-box">
        ${
          zh
            ? "当前为<b>仅本地模式</b>，所有任务和图片仅保存在当前设备。切换到 <b>坚果云同步</b> 或 <b>S3 对象存储</b> 即可开启跨设备同步；选择 S3 时，图片会以二进制直传并自动生成可用于钉钉的公网外链。"
            : "Running in <b>Local-Only mode</b>. Switch to <b>Nutstore WebDAV</b> or <b>S3 Storage</b> anytime; S3 syncs tasks & binary images with direct public URLs."
        }
      </div>`
      : draft.syncProvider === "s3"
        ? `
      <div class="sync-info-box">
        ${
          zh
            ? "使用同一套 <b>S3 兼容对象存储</b> 同步任务 JSON（<code style=\"font-size:11px\">mcode-todos-snapshot.json</code>）与图片（<code style=\"font-size:11px\">images/&lt;id&gt;.&lt;ext&gt;</code>），并自动生成可发给钉钉的公网直链。"
            : "Syncs both tasks JSON and binary images to the same <b>S3-compatible bucket</b> and automatically populates public image URLs."
        }
      </div>
      ${renderS3FieldsBlock(mDraft, zh, {
        showUploadMode: false,
        showSyncAuto: true,
        syncAutoChecked: draft.syncAuto,
      })}`
        : `
      <div class="sync-guide-card">
        <div class="sync-guide-head">
          <strong>${zh ? "30 秒获取坚果云「应用密码」" : "Get your Nutstore App Password"}</strong>
          <button class="btn-secondary-sm" id="toggleNutstoreGuideBtn" type="button" style="padding:2px 8px">
            ${showNutstoreGuide ? (zh ? "收起引导" : "Hide") : (zh ? "查看引导" : "Guide")}
          </button>
        </div>
        ${
          showNutstoreGuide
            ? `<div class="sync-guide-steps">
                <div class="sync-step">
                  <span class="sync-step-num">1</span>
                  <div>
                    ${
                      zh
                        ? `打开坚果云网页版「账户信息 → <b>安全选项</b>」：`
                        : `Open Nutstore <b>Account → Security</b>:`
                    }
                    <div style="margin-top:5px">
                      <button class="btn-secondary-sm" id="openNutstoreSafetyBtn" type="button">${zh ? "打开坚果云安全设置 ↗" : "Open Nutstore Security ↗"}</button>
                    </div>
                  </div>
                </div>
                <div class="sync-step">
                  <span class="sync-step-num">2</span>
                  <div>
                    ${
                      zh
                        ? `在页面下方「第三方应用管理」点 <b>「添加应用」</b>（名称可填 <span class="sync-inline-code">Mcode Todos</span>），生成并复制<b>应用密码</b>。`
                        : `Under <b>Third-party App Management</b>, click <b>Add App</b> (name: <span class="sync-inline-code">Mcode Todos</span>) and copy the generated <b>App Password</b>.`
                    }
                  </div>
                </div>
                <div class="sync-step">
                  <span class="sync-step-num">3</span>
                  <div>
                    ${
                      zh
                        ? `将你的坚果云邮箱和该<b>应用密码</b>填在下方（注意：不是坚果云登录密码），数据将自动同步到网盘 <span class="sync-inline-code">/McodeTodos</span> 目录。`
                        : `Enter your Nutstore email and that <b>App Password</b> below. Data will sync to <span class="sync-inline-code">/McodeTodos</span>.`
                    }
                  </div>
                </div>
              </div>`
            : ""
        }
      </div>

      <div class="sync-field">
        <label class="sync-field-label"><span>${zh ? "坚果云账号（邮箱）" : "Nutstore Email"}</span></label>
        <input class="sync-input" id="syncNutstoreUserInput" type="email" autocomplete="username" placeholder="name@example.com" value="${escapeHtml(draft.nutstoreUsername)}" />
      </div>

      <div class="sync-field">
        <label class="sync-field-label">
          <span>${zh ? "应用密码" : "App Password"}</span>
          <span style="font-weight:400;color:var(--content-subtle)">${zh ? "第三方应用管理生成的专用密码" : "Not your login password"}</span>
        </label>
        <div class="sync-pass-wrap">
          <input class="sync-input" id="syncNutstorePassInput" type="${showSyncPassword ? "text" : "password"}" autocomplete="current-password" placeholder="${zh ? "粘贴坚果云应用密码" : "Paste app password"}" value="${escapeHtml(draft.nutstorePassword)}" />
          <button class="sync-pass-toggle" id="toggleSyncPassBtn" type="button" title="${zh ? (showSyncPassword ? "隐藏密码" : "显示密码") : showSyncPassword ? "Hide password" : "Show password"}">${showSyncPassword ? IC.eyeOff : IC.eye}</button>
        </div>
      </div>

      <label class="sync-check-row">
        <span>${zh ? "数据变更及切回窗口时自动同步" : "Auto-sync on changes & window focus"}</span>
        <input id="syncAutoCheckbox" type="checkbox" ${draft.syncAuto ? "checked" : ""} />
      </label>`;

  const modalBody = isMediaTab
    ? renderMediaConfigBody(mDraft, draft.syncProvider, zh)
    : `
      <div class="sync-mode-grid">
        ${topModeCards
          .map((m) => {
            const active = draft.syncProvider === m.id;
            return `
          <button class="sync-mode-card ${active ? "active" : ""}" data-sync-mode="${m.id}" type="button">
            <span class="sync-mode-name">${escapeHtml(m.name)}</span>
            <span class="sync-mode-desc">${escapeHtml(m.desc)}</span>
          </button>`;
          })
          .join("")}
      </div>

      ${providerBody}
      ${state.syncError && isCloud ? `<div class="sync-error-banner">${escapeHtml(state.syncError)}</div>` : ""}`;

  const footLeft = isMediaTab
    ? isMediaS3 && draft.syncProvider !== "s3"
      ? `<button class="btn-secondary-sm" id="mediaTestBtn" type="button">${zh ? "测试连接" : "Test S3"}</button>`
      : ""
    : isCloud
      ? `<button class="btn-secondary-sm" id="syncTestBtn" type="button">${zh ? "测试连接" : "Test"}</button>
         <button class="btn-secondary-sm" id="syncNowBtn" type="button">${zh ? "立即同步" : "Sync Now"}</button>`
      : "";

  card.innerHTML = `
    <div class="sync-modal-head">
      <div class="sync-modal-title-wrap">
        <span class="sync-modal-title">${zh ? "同步与图床设置" : "Sync & Image Host"}</span>
        <span class="sync-pill ${pillCls}">${escapeHtml(pillText)}</span>
      </div>
      <button class="icon-btn" id="syncModalCloseBtn" type="button">✕</button>
    </div>

    <div class="sync-tab-bar">
      <button class="sync-tab-btn ${!isMediaTab ? "active" : ""}" data-settings-tab="sync" type="button">${zh ? "云端同步" : "Cloud Sync"}</button>
      <button class="sync-tab-btn ${isMediaTab ? "active" : ""}" data-settings-tab="media" type="button">${zh ? "图床外链 (S3)" : "Image Host (S3)"}</button>
    </div>

    <div class="sync-modal-body">
      ${modalBody}
    </div>

    <div class="sync-modal-foot">
      <div class="sync-foot-group">
        ${footLeft}
      </div>
      <div class="sync-foot-group">
        <button class="btn-secondary-sm" id="syncCancelBtn" type="button">${escapeHtml(L().cancelBtn)}</button>
        <button class="btn-primary-sm" id="syncSaveBtn" type="button">${zh ? "保存设置" : "Save"}</button>
      </div>
    </div>
  `;
}

/* ── Master Render ── */

function renderAll(opts?: { preserveFocus?: boolean }): void {
  applyStaticLabels();
  renderNav();
  renderRhythmStrip();
  renderTaskList();
  renderDetail(opts);
  updateQuickAddBadges();
  if (document.getElementById("datePopover")?.classList.contains("open")) {
    positionDatePopover();
  }
  scheduleUiSessionSave();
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

    const detailStatusTrigger = target.closest<HTMLElement>("#detailStatusBtn");
    if (detailStatusTrigger && state.selectedId) {
      const found = findTaskWithPath(state.selectedId, state.tasks);
      if (found) {
        const curStatus = getTaskStatus(found.task);
        const statuses: Array<{ value: TaskStatus; dotColor: string }> = [
          { value: "todo", dotColor: "var(--p3)" },
          { value: "in_progress", dotColor: "var(--in-progress)" },
          { value: "done", dotColor: "var(--success)" },
        ];
        openSelectMenu(
          detailStatusTrigger,
          statuses.map((s) => ({
            value: s.value,
            label: L().statusLabels[s.value],
            dotColor: s.dotColor,
          })),
          curStatus,
          (val) => {
            setTaskStatus(found.task.id, val as TaskStatus);
          },
        );
      }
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

    // Open inline new-list form (from either wide header or slim rail orb)
    if (target.closest("#openNewListBtn") || target.closest("#openNewListBtnSlim")) {
      state.addingList = !state.addingList;
      renderNav();
      if (state.addingList) {
        (document.getElementById("newListNameInput") as HTMLInputElement | null)?.focus();
      }
      return;
    }

    // 3-Stage Segmented Status Control in Detail Inspector
    const segStatusBtn = target.closest<HTMLElement>("[data-detail-set-status]");
    if (segStatusBtn && segStatusBtn.dataset.detailSetStatus && state.selectedId) {
      setTaskStatus(state.selectedId, segStatusBtn.dataset.detailSetStatus as TaskStatus);
      return;
    }

    // Visual Segmented Priority Control in Detail Inspector
    const segPrioBtn = target.closest<HTMLElement>("[data-detail-set-prio]");
    if (segPrioBtn && segPrioBtn.dataset.detailSetPrio !== undefined && state.selectedId) {
      const found = findTaskWithPath(state.selectedId, state.tasks);
      if (found) {
        found.task.priority = Number(segPrioBtn.dataset.detailSetPrio) as PriorityNum;
        found.task.updatedAt = Date.now();
        schedulePersist();
        renderAll();
      }
      return;
    }

    // Interactive 7-Day Rhythm Strip day filter & narrow collapse toggle
    const rhythmDayBtn = target.closest<HTMLElement>("[data-rhythm-day]");
    if (rhythmDayBtn && rhythmDayBtn.dataset.rhythmDay) {
      const ymd = rhythmDayBtn.dataset.rhythmDay;
      state.selectedDayYmd = state.selectedDayYmd === ymd ? null : ymd;
      renderRhythmStrip();
      renderTaskList();
      return;
    }
    if (target.closest("#toggleRhythmBtn")) {
      state.rhythmCollapsed = !state.rhythmCollapsed;
      if (state.rhythmCollapsed) {
        state.selectedDayYmd = null;
      }
      renderRhythmStrip();
      renderTaskList();
      return;
    }
    if (target.closest("#clearRhythmDayBtn")) {
      state.selectedDayYmd = null;
      renderRhythmStrip();
      renderTaskList();
      return;
    }

    if (target.closest("#cycleListColorBtn")) {
      state.newListColorIdx = (state.newListColorIdx + 1) % LIST_COLOR_PALETTE.length;
      const btn = document.getElementById("cycleListColorBtn");
      if (btn) btn.style.background = LIST_COLOR_PALETTE[state.newListColorIdx];
      return;
    }

    // Nav selection (toggle tag/list back to "all" when clicked again)
    const navBtn = target.closest<HTMLElement>("[data-nav]");
    if (navBtn && navBtn.dataset.nav) {
      const next = navBtn.dataset.nav;
      if ((next.startsWith("tag:") || next.startsWith("list:")) && state.activeNav === next) {
        state.activeNav = "all";
      } else {
        state.activeNav = next;
      }
      state.selectedDayYmd = null;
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

    // Sync & media host settings modal & actions
    if (target.closest("#syncStatusBtn") || target.closest("#navBrandSync")) {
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
    const settingsTabBtn = target.closest<HTMLElement>("[data-settings-tab]");
    if (settingsTabBtn && settingsTabBtn.dataset.settingsTab) {
      readDraftInputsIntoSyncDraft();
      syncModalTab = settingsTabBtn.dataset.settingsTab === "media" ? "media" : "sync";
      renderSyncModal();
      return;
    }
    if (target.closest("[data-goto-sync-s3]")) {
      readDraftInputsIntoSyncDraft();
      syncModalTab = "sync";
      renderSyncModal();
      return;
    }
    const mediaProvBtn = target.closest<HTMLElement>("[data-media-provider]");
    if (mediaProvBtn && mediaDraft) {
      readDraftInputsIntoSyncDraft();
      mediaDraft.mediaProvider = mediaProvBtn.dataset.mediaProvider === "s3" ? "s3" : "none";
      mediaBusyMsg = "";
      mediaError = "";
      mediaTestDetail = "";
      renderSyncModal();
      return;
    }
    const s3PresetBtn = target.closest<HTMLElement>("[data-s3-preset]");
    if (s3PresetBtn && mediaDraft) {
      readDraftInputsIntoSyncDraft();
      const preset = s3PresetBtn.dataset.s3Preset as S3Preset;
      if (S3_PRESETS[preset]) {
        const p = S3_PRESETS[preset];
        mediaDraft.s3Preset = preset;
        mediaDraft.s3Region = p.region;
        mediaDraft.s3ForcePathStyle = p.forcePathStyle;
        mediaError = "";
        mediaTestDetail = "";
        renderSyncModal();
      }
      return;
    }
    const mediaModeBtn = target.closest<HTMLElement>("[data-media-upload-mode]");
    if (mediaModeBtn && mediaDraft) {
      readDraftInputsIntoSyncDraft();
      mediaDraft.mediaUploadMode = mediaModeBtn.dataset.mediaUploadMode === "auto" ? "auto" : "onDemand";
      renderSyncModal();
      return;
    }
    if (target.closest("#toggleS3SecretBtn")) {
      readDraftInputsIntoSyncDraft();
      showS3Secret = !showS3Secret;
      renderSyncModal();
      return;
    }
    if (target.closest("#mediaTestBtn") && mediaDraft) {
      readDraftInputsIntoSyncDraft();
      const zh = state.locale === "zh";
      mediaBusyMsg = zh ? "测试中…" : "Testing…";
      mediaError = "";
      mediaTestDetail = "";
      renderSyncModal();
      void window.mcode.plugin
        .request<{ ok: boolean; bucket?: string; sampleUrl?: string; warning?: string }>(
          "media.test",
          mediaDraft,
        )
        .then((res: { ok: boolean; bucket?: string; sampleUrl?: string; warning?: string }) => {
          mediaBusyMsg = res?.ok ? (zh ? "连接正常" : "Connected") : zh ? "连接失败" : "Failed";
          mediaError = "";
          mediaTestDetail = res?.warning
            ? res.warning
            : zh
              ? `读写测试通过（Bucket: ${res?.bucket || mediaDraft?.s3Bucket}）`
              : `Read/write probe OK (Bucket: ${res?.bucket || mediaDraft?.s3Bucket})`;
          renderSyncModal();
          showToast(zh ? "S3 连接测试成功" : "S3 connection OK");
        })
        .catch((err: unknown) => {
          mediaBusyMsg = "";
          mediaTestDetail = "";
          mediaError = err instanceof Error ? err.message : String(err);
          renderSyncModal();
        });
      return;
    }
    const syncModeBtn = target.closest<HTMLElement>("[data-sync-mode]");
    if (syncModeBtn && syncDraft) {
      readDraftInputsIntoSyncDraft();
      const m = syncModeBtn.dataset.syncMode;
      if (m === "local" || m === "nutstore" || m === "s3") {
        syncDraft.syncProvider = m;
      }
      syncBusyMsg = "";
      mediaTestDetail = "";
      mediaError = "";
      state.syncError = "";
      renderSyncModal();
      return;
    }
    if (target.closest("#toggleNutstoreGuideBtn")) {
      readDraftInputsIntoSyncDraft();
      showNutstoreGuide = !showNutstoreGuide;
      renderSyncModal();
      return;
    }
    if (target.closest("#openNutstoreSafetyBtn")) {
      void window.mcode.host.call("shell.openExternal", { url: NUTSTORE_SAFETY_URL }).catch((err: unknown) => {
        state.syncError = err instanceof Error ? err.message : String(err);
        renderSyncModal();
      });
      return;
    }
    if (target.closest("#toggleSyncPassBtn")) {
      readDraftInputsIntoSyncDraft();
      showSyncPassword = !showSyncPassword;
      renderSyncModal();
      return;
    }
    if (target.closest("#syncTestBtn") && syncDraft) {
      readDraftInputsIntoSyncDraft();
      const zh = state.locale === "zh";
      syncBusyMsg = zh ? "测试中…" : "Testing…";
      state.syncError = "";
      mediaTestDetail = "";
      renderSyncModal();
      const override =
        syncDraft.syncProvider === "s3" && mediaDraft
          ? { ...syncDraft, ...mediaDraft }
          : syncDraft;
      void window.mcode.plugin
        .request<{ ok: boolean; detail?: string; warning?: string }>("sync.test", override)
        .then((res: { ok: boolean; detail?: string; warning?: string }) => {
          syncBusyMsg = res?.ok ? (zh ? "连接正常" : "Connected") : zh ? "连接失败" : "Failed";
          state.syncError = "";
          if (syncDraft?.syncProvider === "s3") {
            mediaTestDetail = res?.warning
              ? res.warning
              : zh
                ? `读写测试通过（Bucket: ${res?.detail || mediaDraft?.s3Bucket}）`
                : `Read/write probe OK (Bucket: ${res?.detail || mediaDraft?.s3Bucket})`;
          }
          renderSyncModal();
          showToast(zh ? "连接测试成功" : "Connection OK");
        })
        .catch((err: unknown) => {
          syncBusyMsg = "";
          mediaTestDetail = "";
          state.syncError = err instanceof Error ? err.message : String(err);
          renderSyncModal();
        });
      return;
    }
    if (target.closest("#syncNowBtn") && syncDraft) {
      readDraftInputsIntoSyncDraft();
      const snapshotSync = { ...syncDraft };
      const snapshotMedia = mediaDraft ? { ...mediaDraft } : { ...state.mediaCfg };
      syncBusyMsg = "";
      void Promise.all([persistMediaConfig(snapshotMedia), persistSyncConfig(snapshotSync)]).then(
        () => runCloudSync(false),
      );
      return;
    }
    if (target.closest("#syncSaveBtn") && (syncDraft || mediaDraft)) {
      readDraftInputsIntoSyncDraft();
      const snapshotSync = syncDraft ? { ...syncDraft } : { ...state.syncCfg };
      const snapshotMedia = mediaDraft ? { ...mediaDraft } : { ...state.mediaCfg };
      const activeTab = syncModalTab;
      const zh = state.locale === "zh";
      void persistMediaConfig(snapshotMedia)
        .then(() => persistSyncConfig(snapshotSync))
        .then(async () => {
          closeSyncModal();
          showToast(
            activeTab === "media"
              ? zh
                ? "图床配置已保存"
                : "Image host settings saved"
              : zh
                ? "同步配置已保存"
                : "Sync settings saved",
          );
          if (
            activeTab === "sync" &&
            snapshotSync.syncProvider !== "local" &&
            isSyncConfigured(snapshotSync, snapshotMedia)
          ) {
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

    // View mode segmented switch (list / kanban)
    const modeSwitchBtn = target.closest<HTMLElement>("[data-set-view-mode]");
    if (modeSwitchBtn && modeSwitchBtn.dataset.setViewMode) {
      const nextMode = modeSwitchBtn.dataset.setViewMode === "kanban" ? "kanban" : "list";
      if (state.viewMode !== nextMode) {
        state.viewMode = nextMode;
        document.getElementById("modeListBtn")?.classList.toggle("active", state.viewMode === "list");
        document.getElementById("modeKanbanBtn")?.classList.toggle("active", state.viewMode === "kanban");
        renderTaskList();
        scheduleUiSessionSave();
      }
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

    // Expand/collapse completed subtasks under a parent task
    const doneSubsBtn = target.closest<HTMLElement>("[data-toggle-done-subs]");
    if (doneSubsBtn && doneSubsBtn.dataset.toggleDoneSubs) {
      e.stopPropagation();
      const parentId = doneSubsBtn.dataset.toggleDoneSubs;
      if (state.expandedDoneSubIds.has(parentId)) state.expandedDoneSubIds.delete(parentId);
      else state.expandedDoneSubIds.add(parentId);
      renderTaskList();
      renderDetail({ preserveFocus: true });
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
      if (state.inlineSubParentId !== parentId) {
        state.inlineSubDraft = createEmptySubDraft();
        state.addingInlineSubTag = false;
      }
      state.inlineSubParentId = parentId;
      state.expandedIds.add(parentId);
      renderTaskList();
      (document.getElementById("inlineSubInput") as HTMLInputElement | null)?.focus();
      return;
    }

    // Subtask composer controls (date / priority / tags) for both detail & inline
    const subDateBtn = target.closest<HTMLElement>("[data-sub-date]");
    if (subDateBtn && (subDateBtn.dataset.subDate === "detailSub" || subDateBtn.dataset.subDate === "inlineSub")) {
      e.stopPropagation();
      openDatePopover(subDateBtn, { mode: subDateBtn.dataset.subDate });
      return;
    }
    const subPrioBtn = target.closest<HTMLElement>("[data-sub-prio]");
    if (subPrioBtn && (subPrioBtn.dataset.subPrio === "detailSub" || subPrioBtn.dataset.subPrio === "inlineSub")) {
      e.stopPropagation();
      const scope = subPrioBtn.dataset.subPrio;
      const draft = getSubDraft(scope);
      openSelectMenu(
        subPrioBtn,
        L().priorityDetail.map((label, idx) => ({
          value: String(idx),
          label,
          dotColor: PRIORITY_DOTS[idx],
        })),
        String(draft.priority),
        (val) => {
          draft.priority = Number(val) as PriorityNum;
          updateSubDraftBadges(scope);
        },
      );
      return;
    }
    const subOpenTagBtn = target.closest<HTMLElement>("[data-sub-open-tag]");
    if (
      subOpenTagBtn &&
      (subOpenTagBtn.dataset.subOpenTag === "detailSub" || subOpenTagBtn.dataset.subOpenTag === "inlineSub")
    ) {
      e.stopPropagation();
      setSubAddingTag(subOpenTagBtn.dataset.subOpenTag, true);
      return;
    }
    const subDelTagBtn = target.closest<HTMLElement>("[data-sub-del-tag]");
    if (
      subDelTagBtn &&
      subDelTagBtn.dataset.subDelTag &&
      (subDelTagBtn.dataset.subScope === "detailSub" || subDelTagBtn.dataset.subScope === "inlineSub")
    ) {
      e.stopPropagation();
      const scope = subDelTagBtn.dataset.subScope;
      const tg = subDelTagBtn.dataset.subDelTag;
      const draft = getSubDraft(scope);
      draft.tags = draft.tags.filter((x) => x !== tg);
      updateSubDraftBadges(scope);
      return;
    }
    const subPickTagBtn = target.closest<HTMLElement>("[data-sub-pick-tag]");
    if (
      subPickTagBtn &&
      subPickTagBtn.dataset.subPickTag &&
      (subPickTagBtn.dataset.subScope === "detailSub" || subPickTagBtn.dataset.subScope === "inlineSub")
    ) {
      e.stopPropagation();
      const scope = subPickTagBtn.dataset.subScope;
      const tg = subPickTagBtn.dataset.subPickTag;
      const draft = getSubDraft(scope);
      if (!draft.tags.includes(tg)) draft.tags = [...draft.tags, tg];
      setSubAddingTag(scope, false);
      return;
    }

    // Commit inline subtask composer
    const commitSubBtn = target.closest<HTMLElement>("[data-commit-inline-sub]");
    if (commitSubBtn && commitSubBtn.dataset.commitInlineSub) {
      e.stopPropagation();
      const input = document.getElementById("inlineSubInput") as HTMLInputElement | null;
      const parentId = commitSubBtn.dataset.commitInlineSub;
      if (input && input.value.trim()) {
        const draft = { ...state.inlineSubDraft, tags: [...state.inlineSubDraft.tags] };
        state.inlineSubDraft = createEmptySubDraft();
        state.addingInlineSubTag = false;
        state.inlineSubParentId = null;
        addSubtaskTo(parentId, input.value, draft);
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
      const nextId = selEl.dataset.select;
      const isSidebar = document.documentElement.dataset.layout === "sidebar";
      const detailCol = document.getElementById("detailCol");
      const fromInsideDetail = Boolean(detailCol && detailCol.contains(selEl));
      const detailOpen = Boolean(detailCol?.classList.contains("mobile-open"));
      const detailWasFull = Boolean(detailCol?.classList.contains("mobile-full"));

      // Returning directly to the previous task (e.g., via breadcrumb) pops cleanly.
      const topReturn = detailReturnStack[detailReturnStack.length - 1];
      if (isSidebar && fromInsideDetail && topReturn && topReturn.taskId === nextId) {
        closeOrPopDetailDrawer();
        return;
      }

      if (isSidebar) {
        if (fromInsideDetail && detailOpen && state.selectedId && state.selectedId !== nextId) {
          const snap = captureCurrentDetailUnderlay();
          detailReturnStack.push({
            taskId: state.selectedId,
            fullPage: detailWasFull,
            notesMode: state.notesMode,
            scrollTop: snap.scrollTop,
            underlayHtml: snap.html,
            underlayScrollTop: snap.scrollTop,
          });
        } else if (!fromInsideDetail) {
          resetDetailDrawerStack();
        }
      }

      state.selectedId = nextId;
      state.addingTag = false;
      renderTaskList();
      renderDetail();

      if (isSidebar) {
        const selected = findTaskWithPath(nextId, state.tasks)?.task;
        const hasSubtasks = Boolean(selected && selected.children.length > 0);
        const parentEntry = detailReturnStack[detailReturnStack.length - 1];
        if (!hasSubtasks && parentEntry) {
          showDetailUnderlayFromHtml(parentEntry.underlayHtml, parentEntry.underlayScrollTop);
        } else {
          clearDetailUnderlay();
        }
        setDetailDrawerOpen(true, hasSubtasks);
      }
      return;
    }

    // Sidebar drawer back button & backdrop click-outside close (pops back to parent detail if stacked)
    if (target.closest("#detailBackBtn") || target.closest("#detailBackdrop")) {
      closeOrPopDetailDrawer();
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
        singleTimeRangeMode = "point";
        activeTimeEndpoint = "end";
        exactTimePanelOpen = isClockTimeStr(cur.dueTime);
        applySchedulePatch({
          startDate: "",
          startTime: "",
          dueDate: cur.dueDate || cur.startDate,
        });
      } else {
        const base = cur.startDate || cur.dueDate || todayYMD();
        const end = cur.dueDate && cur.dueDate > base ? cur.dueDate : addDaysYMD(base, 1);
        activeEndpoint = "start";
        activeTimeEndpoint = "start";
        exactTimePanelOpen = isClockTimeStr(cur.startTime);
        applySchedulePatch({ startDate: base, dueDate: end });
      }
      return;
    }
    const epBtn = target.closest<HTMLElement>("[data-ep]");
    if (epBtn && (epBtn.dataset.ep === "start" || epBtn.dataset.ep === "end")) {
      activeEndpoint = epBtn.dataset.ep;
      activeTimeEndpoint = epBtn.dataset.ep;
      exactTimePanelOpen = isClockTimeStr(getActiveTimeValue(getDateTargetValue()));
      renderDatePopover();
      positionDatePopover();
      return;
    }
    const timeEpBtn = target.closest<HTMLElement>("[data-time-ep]");
    if (timeEpBtn && (timeEpBtn.dataset.timeEp === "start" || timeEpBtn.dataset.timeEp === "end")) {
      activeTimeEndpoint = timeEpBtn.dataset.timeEp;
      exactTimePanelOpen = true;
      renderDatePopover();
      positionDatePopover();
      return;
    }
    const timeModeBtn = target.closest<HTMLElement>("[data-time-mode]");
    if (timeModeBtn && timeModeBtn.dataset.timeMode) {
      const m = timeModeBtn.dataset.timeMode;
      if (m === "allday") {
        setActiveTimeValue("");
      } else if (m === "am") {
        setActiveTimeValue("am");
      } else if (m === "pm") {
        setActiveTimeValue("pm");
      } else if (m === "exact") {
        exactTimePanelOpen = true;
        if (pickerMode === "single" && singleTimeRangeMode === "point") {
          activeTimeEndpoint = "end";
        }
        renderDatePopover();
        positionDatePopover();
      }
      return;
    }
    const subModeBtn = target.closest<HTMLElement>("[data-time-submode]");
    if (subModeBtn && (subModeBtn.dataset.timeSubmode === "point" || subModeBtn.dataset.timeSubmode === "range")) {
      const nextSub = subModeBtn.dataset.timeSubmode;
      const cur = getDateTargetValue();
      singleTimeRangeMode = nextSub;
      exactTimePanelOpen = true;
      if (nextSub === "range") {
        const d = cur.dueDate || cur.startDate || todayYMD();
        activeTimeEndpoint = "start";
        const startT = isClockTimeStr(cur.startTime) ? cur.startTime : isClockTimeStr(cur.dueTime) ? cur.dueTime : "09:00";
        let endT = isClockTimeStr(cur.dueTime) && cur.dueTime > startT ? cur.dueTime : "";
        if (!endT) {
          const p = parseHM(startT);
          endT = p ? fmtHM(Math.min(23, p.h + 1), p.m) : "10:00";
        }
        applySchedulePatch({ startDate: d, dueDate: d, startTime: startT, dueTime: endT });
      } else {
        activeTimeEndpoint = "end";
        const pointT = isClockTimeStr(cur.startTime) ? cur.startTime : isClockTimeStr(cur.dueTime) ? cur.dueTime : "";
        applySchedulePatch({ startDate: "", startTime: "", dueTime: pointT });
      }
      return;
    }
    const rangePresetBtn = target.closest<HTMLElement>("[data-time-range-preset]");
    if (rangePresetBtn && rangePresetBtn.dataset.timeRangePreset) {
      const [startT, endT] = rangePresetBtn.dataset.timeRangePreset.split("-");
      const cur = getDateTargetValue();
      const d = cur.dueDate || cur.startDate || todayYMD();
      exactTimePanelOpen = true;
      singleTimeRangeMode = "range";
      applySchedulePatch({ startDate: d, dueDate: d, startTime: startT, dueTime: endT });
      return;
    }
    const presetTimeBtn = target.closest<HTMLElement>("[data-time-preset]");
    if (presetTimeBtn && presetTimeBtn.dataset.timePreset) {
      setActiveTimeValue(presetTimeBtn.dataset.timePreset);
      return;
    }
    const hourBtn = target.closest<HTMLElement>("[data-time-hour]");
    if (hourBtn && hourBtn.dataset.timeHour !== undefined) {
      const h = Number(hourBtn.dataset.timeHour);
      const cur = parseHM(getActiveTimeValue(getDateTargetValue()));
      const m = cur ? cur.m : 0;
      setActiveTimeValue(fmtHM(h, m));
      return;
    }
    const minBtn = target.closest<HTMLElement>("[data-time-min]");
    if (minBtn && minBtn.dataset.timeMin !== undefined) {
      const m = Number(minBtn.dataset.timeMin);
      const cur = parseHM(getActiveTimeValue(getDateTargetValue()));
      const h = cur ? cur.h : 9;
      setActiveTimeValue(fmtHM(h, m));
      return;
    }
    if (target.closest("[data-qr-clear]")) {
      exactTimePanelOpen = false;
      singleTimeRangeMode = "point";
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
    if (target.closest("[data-qd-daily]")) {
      const cur = getDateTargetValue();
      const nextRepeat: RepeatRule = cur.repeat === "daily" ? "none" : "daily";
      const patch: Partial<ScheduleFields> = { repeat: nextRepeat };
      if (nextRepeat === "daily" && !cur.dueDate && !cur.startDate) {
        patch.dueDate = todayYMD();
      }
      applySchedulePatch(patch);
      return;
    }
    const qdBtn = target.closest<HTMLElement>("[data-qd]");
    if (qdBtn) {
      const ymd = qdBtn.dataset.qd ?? "";
      const cur = getDateTargetValue();
      const nextRepeat: RepeatRule = cur.repeat === "daily" ? "none" : cur.repeat;
      if (singleTimeRangeMode === "range" && cur.startTime) {
        applySchedulePatch({ startDate: ymd, dueDate: ymd, repeat: nextRepeat });
      } else {
        applySchedulePatch({ startDate: "", startTime: "", dueDate: ymd, repeat: nextRepeat });
      }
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
      positionDatePopover();
      return;
    }
    if (target.closest("#calNext")) {
      calMonth++;
      if (calMonth > 11) {
        calMonth = 0;
        calYear++;
      }
      renderDatePopover();
      positionDatePopover();
      return;
    }

    // Notes mode toggle
    const nmBtn = target.closest<HTMLElement>("[data-notes-mode]");
    if (nmBtn && (nmBtn.dataset.notesMode === "preview" || nmBtn.dataset.notesMode === "edit")) {
      state.notesMode = nmBtn.dataset.notesMode;
      renderDetail();
      if (state.notesMode === "edit") {
        const ta = document.getElementById("detailNotesInput") as HTMLTextAreaElement | null;
        if (ta) {
          ta.focus();
          ta.setSelectionRange(ta.value.length, ta.value.length);
        }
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
      setReaderMode(rMode.dataset.rmode === "preview" ? "preview" : "split");
      scheduleUiSessionSave();
      return;
    }

    // Image upload triggers (inside Notes section & fullscreen reader)
    if (target.closest("#uploadImgBtn") || target.closest("#readerUploadImgBtn")) {
      (document.getElementById("hiddenFileInput") as HTMLInputElement | null)?.click();
      return;
    }

    // Copy / upload image public URL
    const copyImgUrlBtn = target.closest<HTMLElement>("[data-copy-img-url]");
    if (copyImgUrlBtn && copyImgUrlBtn.dataset.copyImgUrl) {
      e.stopPropagation();
      void copyImageUrlWithAutoUpload(copyImgUrlBtn.dataset.copyImgUrl);
      return;
    }

    // Delete single image (also strip inline markdown reference)
    const delImgBtn = target.closest<HTMLElement>("[data-del-img]");
    if (delImgBtn && delImgBtn.dataset.delImg) {
      e.stopPropagation();
      const imgId = delImgBtn.dataset.delImg;
      const found = state.selectedId ? findTaskWithPath(state.selectedId, state.tasks) : null;
      if (found) {
        found.task.images = found.task.images.filter((im) => im.id !== imgId);
        const escapedId = imgId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const cleanedNotes = found.task.notes
          .replace(new RegExp(`\\n?!\\[[^\\]]*\\]\\(img:${escapedId}\\)`, "g"), "")
          .replace(/^\n+/, "");
        found.task.notes = cleanedNotes;
        found.task.updatedAt = Date.now();
        revokeImageUrl(imgId);
        void deleteImageBlob(imgId);
        schedulePersist();
        renderAll();
        if (document.getElementById("readerModalMask")?.classList.contains("open")) {
          const prev = document.getElementById("readerPreview");
          if (prev) prev.innerHTML = renderTaskNotesPreview(found.task);
          hydrateVisibleImages();
        }
        showToast(L().toastImgRemoved);
      }
      return;
    }

    // Open lightbox from inline markdown image or thumbnail
    const lbByIdEl = target.closest<HTMLElement>("[data-open-lb-id]");
    if (lbByIdEl && lbByIdEl.dataset.openLbId) {
      e.stopPropagation();
      void openLightboxById(lbByIdEl.dataset.openLbId);
      return;
    }
    if (target.closest("#lbCopyUrl")) {
      const found = state.selectedId ? findTaskWithPath(state.selectedId, state.tasks) : null;
      const meta = found?.task.images[lbIndex];
      if (meta) void copyImageUrlWithAutoUpload(meta.id);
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
        const draft = { ...state.detailSubDraft, tags: [...state.detailSubDraft.tags] };
        state.detailSubDraft = createEmptySubDraft();
        state.addingDetailSubTag = false;
        addSubtaskTo(state.selectedId, input.value, draft);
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

  // Keep focus inside #detailNotesInput when clicking Markdown toolbar buttons
  document.addEventListener("mousedown", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("[data-md-insert]")) {
      e.preventDefault();
    }
  });

  // Protect active IME composition and flush deferred detail re-renders on blur
  const flushPendingDetailRerender = () => {
    if (!pendingDetailRerender) return;
    window.setTimeout(() => {
      if (!pendingDetailRerender || isEditingDetailField()) return;
      if (
        document.getElementById("selectPopover")?.classList.contains("open") ||
        document.getElementById("datePopover")?.classList.contains("open")
      ) {
        return;
      }
      renderDetail();
    }, 0);
  };
  document.addEventListener("compositionstart", (e) => {
    const el = e.target as HTMLElement | null;
    if (
      el &&
      (el.id === "detailNotesInput" ||
        el.id === "detailTitleInput" ||
        el.id === "readerTextarea" ||
        document.getElementById("detailCol")?.contains(el))
    ) {
      isImeComposing = true;
    }
  });
  document.addEventListener("compositionend", (e) => {
    const el = e.target as HTMLElement | null;
    if (
      el &&
      (el.id === "detailNotesInput" ||
        el.id === "detailTitleInput" ||
        el.id === "readerTextarea" ||
        document.getElementById("detailCol")?.contains(el))
    ) {
      isImeComposing = false;
      flushPendingDetailRerender();
    }
  });
  document.addEventListener("focusout", (e) => {
    const el = e.target as HTMLElement | null;
    if (el && (el.id === "detailNotesInput" || el.id === "detailTitleInput" || el.id === "readerTextarea" || document.getElementById("detailCol")?.contains(el))) {
      if (isImeComposing) isImeComposing = false;
      flushPendingDetailRerender();
    }
  });

  // Double-click notes preview to enter edit mode (ignore clicks on images)
  document.addEventListener("dblclick", (e) => {
    const target = e.target as HTMLElement;
    if (target.closest("[data-open-lb-id]") || target.closest("[data-del-img]") || target.closest("[data-copy-img-url]")) return;
    if (target.closest("#detailNotesPreview")) {
      state.notesMode = "edit";
      renderDetail();
      const ta = document.getElementById("detailNotesInput") as HTMLTextAreaElement | null;
      if (ta) {
        ta.focus();
        ta.setSelectionRange(ta.value.length, ta.value.length);
      }
    }
  });

  // Live text inputs
  document.addEventListener("input", (e) => {
    const el = e.target as HTMLInputElement | HTMLTextAreaElement;
    if (
      mediaDraft &&
      (el.id === "s3EndpointInput" ||
        el.id === "s3BucketInput" ||
        el.id === "s3PublicBaseUrlInput" ||
        el.id === "s3PrefixInput")
    ) {
      readDraftInputsIntoSyncDraft();
      const previewEl = document.querySelector<HTMLElement>(".s3-url-preview");
      if (previewEl) {
        const prefix = state.locale === "zh" ? "链接示例：" : "Sample URL: ";
        previewEl.textContent = `${prefix}${buildS3UrlPreview(mediaDraft)}`;
      }
      return;
    }
    if (el.id === "searchInput") {
      state.search = el.value;
      captureActiveEditFromElement(el);
      renderTaskList();
      scheduleUiSessionSave();
    } else if (el.id === "qaTitle") {
      captureActiveEditFromElement(el);
      syncQuickAddExpanded();
      scheduleUiSessionSave();
    } else if (el.id === "detailTitleInput" && state.selectedId) {
      const found = findTaskWithPath(state.selectedId, state.tasks);
      if (found) {
        const now = Date.now();
        lastLocalTitleEditAt = now;
        found.task.title = el.value;
        found.task.updatedAt = now;
        persistLiveTaskPatch({ id: found.task.id, title: found.task.title, notes: found.task.notes, updatedAt: now });
        captureActiveEditFromElement(el);
        el.style.height = "auto";
        el.style.height = `${el.scrollHeight}px`;
        schedulePersist();
        renderTaskList();
        scheduleUiSessionSave();
      }
    } else if (el.id === "detailNotesInput" && state.selectedId) {
      const found = findTaskWithPath(state.selectedId, state.tasks);
      if (found) {
        const now = Date.now();
        lastLocalNoteEditAt = now;
        found.task.notes = el.value;
        found.task.updatedAt = now;
        persistLiveTaskPatch({ id: found.task.id, title: found.task.title, notes: found.task.notes, updatedAt: now });
        captureActiveEditFromElement(el);
        const cc = document.getElementById("notesCharCount");
        if (cc) cc.textContent = L().charsCount(el.value.length);
        schedulePersist();
        scheduleUiSessionSave();
      }
    } else if (el.id === "readerTextarea" && state.selectedId) {
      const found = findTaskWithPath(state.selectedId, state.tasks);
      if (found) {
        const now = Date.now();
        lastLocalNoteEditAt = now;
        found.task.notes = el.value;
        found.task.updatedAt = now;
        persistLiveTaskPatch({ id: found.task.id, title: found.task.title, notes: found.task.notes, updatedAt: now });
        captureActiveEditFromElement(el);
        const prev = document.getElementById("readerPreview");
        if (prev) {
          prev.innerHTML = renderTaskNotesPreview(found.task);
          hydrateVisibleImages();
        }
        schedulePersist();
        scheduleUiSessionSave();
      }
    } else if (el.id === "detailNewSubInput") {
      syncSubComposerExpanded();
    } else if (el.id === "calCustomTimeInput") {
      // Do not re-render on every keystroke so focus stays intact; apply on change/Enter.
      return;
    }
  });

  // File & custom time input changes
  document.addEventListener("change", (e) => {
    const el = e.target as HTMLInputElement;
    if (el.id === "hiddenFileInput") {
      const files = el.files;
      if (files && files.length > 0) {
        void addImagesToSelectedTask(files);
      }
      el.value = "";
    } else if (el.id === "calCustomTimeInput") {
      const parsed = coerceTimeInput(el.value);
      if (parsed !== null) setActiveTimeValue(parsed);
      else renderDatePopover();
    } else if (el.id === "s3ForcePathStyleCheckbox" && mediaDraft) {
      readDraftInputsIntoSyncDraft();
      const previewEl = document.querySelector<HTMLElement>(".s3-url-preview");
      if (previewEl) {
        const prefix = state.locale === "zh" ? "链接示例：" : "Sample URL: ";
        previewEl.textContent = `${prefix}${buildS3UrlPreview(mediaDraft)}`;
      }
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
    } else if (e.key === "Enter" && el.id === "calCustomTimeInput") {
      e.preventDefault();
      const parsed = coerceTimeInput(el.value);
      if (parsed !== null) setActiveTimeValue(parsed);
      else renderDatePopover();
    } else if (e.key === "Enter" && (el.id === "detailSubTagInput" || el.id === "inlineSubTagInput")) {
      e.preventDefault();
      const scope: "detailSub" | "inlineSub" = el.id === "detailSubTagInput" ? "detailSub" : "inlineSub";
      const tg = el.value.trim().replace(/^#+/, "");
      const draft = getSubDraft(scope);
      if (tg && !draft.tags.includes(tg)) draft.tags = [...draft.tags, tg];
      setSubAddingTag(scope, false);
    } else if (e.key === "Enter" && el.id === "detailNewSubInput" && state.selectedId) {
      e.preventDefault();
      if (el.value.trim()) {
        const draft = { ...state.detailSubDraft, tags: [...state.detailSubDraft.tags] };
        state.detailSubDraft = createEmptySubDraft();
        state.addingDetailSubTag = false;
        addSubtaskTo(state.selectedId, el.value, draft);
        (document.getElementById("detailNewSubInput") as HTMLInputElement | null)?.focus();
      }
    } else if (e.key === "Enter" && el.id === "inlineSubInput") {
      e.preventDefault();
      const parentId = el.dataset.parentId;
      if (parentId && el.value.trim()) {
        const draft = { ...state.inlineSubDraft, tags: [...state.inlineSubDraft.tags] };
        state.inlineSubDraft = createEmptySubDraft();
        state.addingInlineSubTag = false;
        state.inlineSubParentId = null;
        addSubtaskTo(parentId, el.value, draft);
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
      const hadOverlayOpen =
        Boolean(document.getElementById("selectPopover")?.classList.contains("open")) ||
        Boolean(document.getElementById("datePopover")?.classList.contains("open")) ||
        Boolean(document.getElementById("confirmMask")?.classList.contains("open")) ||
        Boolean(document.getElementById("syncModalMask")?.classList.contains("open")) ||
        Boolean(document.getElementById("lightboxMask")?.classList.contains("open")) ||
        Boolean(document.getElementById("readerModalMask")?.classList.contains("open")) ||
        state.addingTag ||
        state.addingDetailSubTag ||
        state.addingInlineSubTag ||
        Boolean(state.inlineSubParentId) ||
        state.addingList;
      if (state.addingDetailSubTag) {
        setSubAddingTag("detailSub", false);
        e.preventDefault();
        return;
      }
      if (state.addingInlineSubTag) {
        setSubAddingTag("inlineSub", false);
        e.preventDefault();
        return;
      }
      if (state.inlineSubParentId) {
        state.inlineSubParentId = null;
        state.inlineSubDraft = createEmptySubDraft();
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
      if (!hadOverlayOpen && document.documentElement.dataset.layout === "sidebar") {
        closeOrPopDetailDrawer();
      }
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

  // Track active input focus/selection & scroll positions for seamless cross-remount restore
  document.addEventListener("focusin", (e) => {
    const el = e.target as HTMLElement | null;
    if (el && TRACKED_EDIT_IDS.has(el.id)) {
      captureActiveEditFromElement(el);
      scheduleUiSessionSave();
    }
  });
  document.addEventListener("keyup", (e) => {
    const el = e.target as HTMLElement | null;
    if (el && TRACKED_EDIT_IDS.has(el.id)) {
      captureActiveEditFromElement(el);
      scheduleUiSessionSave();
    }
  });
  document.addEventListener("mouseup", (e) => {
    const el = e.target as HTMLElement | null;
    if (el && TRACKED_EDIT_IDS.has(el.id)) {
      captureActiveEditFromElement(el);
      scheduleUiSessionSave();
    } else if (el && !el.closest("[data-md-insert]")) {
      lastActiveEdit = null;
    }
  });
  document.addEventListener(
    "scroll",
    (e) => {
      const el = e.target as HTMLElement | null;
      if (!el) return;
      if (
        el.id === "navCol" ||
        el.id === "taskScroll" ||
        el.id === "detailNotesInput" ||
        el.id === "detailNotesPreview" ||
        el.id === "readerTextarea" ||
        el.id === "readerPreview" ||
        el.classList?.contains("detail-body") ||
        el.classList?.contains("kanban-board")
      ) {
        lastScrollTops = readCurrentScrollTops();
        scheduleUiSessionSave();
      }
    },
    true,
  );

  window.addEventListener("blur", flushOnHideOrBlur);
  window.addEventListener("pagehide", flushOnHideOrBlur);
  window.addEventListener("beforeunload", flushOnHideOrBlur);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushOnHideOrBlur();
  });

  window.addEventListener("resize", updateResponsiveLayout);
  window.addEventListener("focus", () => {
    if (!state.syncCfg.syncAuto || !isSyncConfigured()) return;
    if (Date.now() - lastFocusSyncAt < 20_000) return;
    lastFocusSyncAt = Date.now();
    try { window.localStorage.setItem(LAST_FOCUS_SYNC_KEY, String(lastFocusSyncAt)); } catch {}
    void runCloudSync(true);
  });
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
      nutstoreUsername?: string;
      nutstorePassword?: string;
      mediaProvider?: MediaProvider;
      mediaUploadMode?: MediaUploadMode;
      s3Preset?: S3Preset;
      s3Endpoint?: string;
      s3Region?: string;
      s3Bucket?: string;
      s3AccessKey?: string;
      s3SecretKey?: string;
      s3PublicBaseUrl?: string;
      s3Prefix?: string;
      s3ForcePathStyle?: boolean;
    }>();
    if (settings.defaultPriority === "high") state.qa.priority = 0;
    else if (settings.defaultPriority === "low") state.qa.priority = 2;
    else state.qa.priority = 1;
    if (typeof settings.showCompleted === "boolean") state.showCompleted = settings.showCompleted;

    if (
      settings.syncProvider === "local" ||
      settings.syncProvider === "nutstore" ||
      settings.syncProvider === "s3"
    ) {
      state.syncCfg.syncProvider = settings.syncProvider;
    }
    if (typeof settings.syncAuto === "boolean") state.syncCfg.syncAuto = settings.syncAuto;
    if (typeof settings.nutstoreUsername === "string") {
      state.syncCfg.nutstoreUsername = settings.nutstoreUsername;
    }
    if (typeof settings.nutstorePassword === "string") {
      state.syncCfg.nutstorePassword = settings.nutstorePassword;
    }

    if (settings.mediaProvider === "none" || settings.mediaProvider === "s3") {
      state.mediaCfg.mediaProvider = settings.mediaProvider;
    }
    if (settings.mediaUploadMode === "onDemand" || settings.mediaUploadMode === "auto") {
      state.mediaCfg.mediaUploadMode = settings.mediaUploadMode;
    }
    if (settings.s3Preset && settings.s3Preset in S3_PRESETS) {
      state.mediaCfg.s3Preset = settings.s3Preset;
    }
    if (typeof settings.s3Endpoint === "string") state.mediaCfg.s3Endpoint = settings.s3Endpoint;
    if (typeof settings.s3Region === "string") state.mediaCfg.s3Region = settings.s3Region;
    if (typeof settings.s3Bucket === "string") state.mediaCfg.s3Bucket = settings.s3Bucket;
    if (typeof settings.s3AccessKey === "string") state.mediaCfg.s3AccessKey = settings.s3AccessKey;
    if (typeof settings.s3SecretKey === "string") state.mediaCfg.s3SecretKey = settings.s3SecretKey;
    if (typeof settings.s3PublicBaseUrl === "string") state.mediaCfg.s3PublicBaseUrl = settings.s3PublicBaseUrl;
    if (typeof settings.s3Prefix === "string") state.mediaCfg.s3Prefix = settings.s3Prefix;
    if (typeof settings.s3ForcePathStyle === "boolean") {
      state.mediaCfg.s3ForcePathStyle = settings.s3ForcePathStyle;
    }
  } catch {
    // defaults apply
  }

  try {
    const projects = await window.mcode.host.call<ProjectRef[]>("project.list");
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
      const hasV3Cache = Boolean(window.localStorage.getItem(PANEL_WIDTH_STORAGE_KEY));
      const isLegacyDefaultNav = snap.panelWidths.nav === 70 || snap.panelWidths.nav === 196;
      const migratedNav = !hasV3Cache && isLegacyDefaultNav ? PANEL_BOUNDS.navDefault : snap.panelWidths.nav;
      const migratedDetail = !hasV3Cache && snap.panelWidths.detail === 400 ? PANEL_BOUNDS.detailDefault : snap.panelWidths.detail;
      state.panelWidths = normalizePanelWidths({ ...snap.panelWidths, nav: migratedNav, detail: migratedDetail });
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

  // Reconcile with the worker store (AI edits made while the panel was closed).
  await syncWorkerStateOnBoot();

  // Restore UI session snapshot (survives host webview unmount/remount on tab switch or layout switch).
  const uiSnap = readUiSessionSnapshot();
  const livePatch = readLiveTaskPatch();
  const latestPatch =
    livePatch && (!uiSnap?.unsavedTaskPatch || livePatch.updatedAt >= uiSnap.unsavedTaskPatch.updatedAt)
      ? livePatch
      : uiSnap?.unsavedTaskPatch || null;
  if (latestPatch) {
    const target = findTaskWithPath(latestPatch.id, state.tasks)?.task;
    if (target && latestPatch.updatedAt > (target.updatedAt || 0)) {
      target.title = latestPatch.title;
      target.notes = latestPatch.notes;
      target.updatedAt = latestPatch.updatedAt;
      lastEditedTaskPatch = latestPatch;
      void persistNow(true, true);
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

  let restoredSelected = false;
  if (uiSnap) {
    if (
      uiSnap.filterProjectId === "__all__" ||
      state.projects.some((p) => p.id === uiSnap.filterProjectId)
    ) {
      state.filterProjectId = uiSnap.filterProjectId;
    }
    if (typeof uiSnap.activeNav === "string" && uiSnap.activeNav) {
      const validList = !uiSnap.activeNav.startsWith("list:") || state.lists.some((l) => l.id === uiSnap.activeNav.slice(5));
      if (validList) state.activeNav = uiSnap.activeNav;
    }
    if (uiSnap.viewMode === "list" || uiSnap.viewMode === "kanban") {
      state.viewMode = uiSnap.viewMode;
    }
    if (typeof uiSnap.searchOpen === "boolean") state.searchOpen = uiSnap.searchOpen;
    if (typeof uiSnap.search === "string") state.search = uiSnap.search;
    if (typeof uiSnap.doneCollapsed === "boolean") state.doneCollapsed = uiSnap.doneCollapsed;
    if (uiSnap.notesMode === "preview" || uiSnap.notesMode === "edit") state.notesMode = uiSnap.notesMode;
    if (Array.isArray(uiSnap.expandedIds)) {
      state.expandedIds = new Set(uiSnap.expandedIds.filter((id) => typeof id === "string"));
    }
    if (uiSnap.qa && typeof uiSnap.qa === "object") {
      state.qa = { ...state.qa, ...uiSnap.qa };
      if (!state.lists.some((l) => l.id === state.qa.listId)) state.qa.listId = "inbox";
    }
    if (uiSnap.selectedId && findTaskWithPath(uiSnap.selectedId, state.tasks)) {
      state.selectedId = uiSnap.selectedId;
      restoredSelected = true;
    }
  }

  if (!restoredSelected && state.tasks.length > 0 && document.documentElement.dataset.layout !== "sidebar") {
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
      renderAll({ preserveFocus: true });
    }
  });
  window.mcode.on("worker.event", (p: { event?: string; payload?: unknown }) => {
    if (p?.event === "tasks.changed") {
      applyWorkerChange(p.payload as WorkerTaskChange);
    }
  });

  renderAll();
  if (uiSnap) {
    const searchInputEl = document.getElementById("searchInput") as HTMLInputElement | null;
    if (searchInputEl) searchInputEl.value = state.search;
    setSearchOpen(state.searchOpen, false);
    const qaTitleEl = document.getElementById("qaTitle") as HTMLInputElement | null;
    if (qaTitleEl && typeof uiSnap.qaTitle === "string") {
      qaTitleEl.value = uiSnap.qaTitle;
    }
    syncQuickAddExpanded();

    if (document.documentElement.dataset.layout === "sidebar" && uiSnap.drawerOpen && state.selectedId) {
      if (Array.isArray(uiSnap.returnStack)) {
        const savedNotesMode = state.notesMode;
        const savedSelectedId = state.selectedId;
        detailReturnStack.length = 0;
        for (const entry of uiSnap.returnStack) {
          if (!findTaskWithPath(entry.taskId, state.tasks)) continue;
          state.selectedId = entry.taskId;
          state.notesMode = entry.notesMode === "edit" ? "edit" : "preview";
          renderDetail();
          const snapUnderlay = captureCurrentDetailUnderlay();
          detailReturnStack.push({
            taskId: entry.taskId,
            fullPage: Boolean(entry.fullPage),
            notesMode: state.notesMode,
            scrollTop: entry.scrollTop || 0,
            underlayHtml: snapUnderlay.html,
            underlayScrollTop: entry.scrollTop || 0,
          });
        }
        state.selectedId = savedSelectedId;
        state.notesMode = savedNotesMode;
        renderDetail();
        const topParent = detailReturnStack[detailReturnStack.length - 1];
        if (!uiSnap.drawerFullPage && topParent) {
          showDetailUnderlayFromHtml(topParent.underlayHtml, topParent.underlayScrollTop);
        }
      }
      setDetailDrawerOpen(true, Boolean(uiSnap.drawerFullPage));
    }

    if (uiSnap.readerOpen && state.selectedId) {
      openReaderModal();
      setReaderMode(uiSnap.readerMode === "preview" ? "preview" : "split");
    }

    if (uiSnap.scroll) {
      lastScrollTops = { ...lastScrollTops, ...uiSnap.scroll };
      const applyScrolls = () => {
        const setScroll = (el: HTMLElement | null, val: number | undefined) => {
          if (el && typeof val === "number" && Number.isFinite(val) && val > 0) el.scrollTop = val;
        };
        setScroll(document.getElementById("navCol"), uiSnap.scroll.navScroll);
        setScroll(document.getElementById("taskScroll"), uiSnap.scroll.taskScroll);
        const kb = document.querySelector<HTMLElement>(".kanban-board");
        if (kb && typeof uiSnap.scroll.kanbanScrollLeft === "number" && uiSnap.scroll.kanbanScrollLeft > 0) {
          kb.scrollLeft = uiSnap.scroll.kanbanScrollLeft;
        }
        setScroll(
          document.getElementById("detailCol")?.querySelector<HTMLElement>(".detail-body") ?? null,
          uiSnap.scroll.detailBody,
        );
        setScroll(document.getElementById("detailNotesInput"), uiSnap.scroll.notesInput);
        setScroll(document.getElementById("detailNotesPreview"), uiSnap.scroll.notesPreview);
        setScroll(document.getElementById("readerTextarea"), uiSnap.scroll.readerInput);
        setScroll(document.getElementById("readerPreview"), uiSnap.scroll.readerPreview);
      };
      applyScrolls();
      requestAnimationFrame(applyScrolls);
    }

    if (uiSnap.activeEdit && TRACKED_EDIT_IDS.has(uiSnap.activeEdit.id)) {
      const el = document.getElementById(uiSnap.activeEdit.id) as HTMLInputElement | HTMLTextAreaElement | null;
      if (el) {
        lastActiveEdit = { ...uiSnap.activeEdit };
        const s = Math.min(uiSnap.activeEdit.selStart, el.value.length);
        const e = Math.min(uiSnap.activeEdit.selEnd, el.value.length);
        try {
          el.setSelectionRange(s, e);
        } catch {
          // ignore unsupported input types
        }
        if (document.hasFocus()) {
          el.focus({ preventScroll: true });
        }
      }
    }
  }
  uiRestoring = false;
  updateSyncStatusButton();
  if (state.syncCfg.syncAuto && isSyncConfigured()) {
    try {
      const prevSyncAt = Number(window.localStorage.getItem(LAST_FOCUS_SYNC_KEY) || "0");
      if (Number.isFinite(prevSyncAt)) lastFocusSyncAt = Math.max(lastFocusSyncAt, prevSyncAt);
    } catch {}
    if (Date.now() - lastFocusSyncAt >= 20_000) {
      lastFocusSyncAt = Date.now();
      try { window.localStorage.setItem(LAST_FOCUS_SYNC_KEY, String(lastFocusSyncAt)); } catch {}
      void runCloudSync(true);
    }
  }
}

void boot();
