// 视频队列与任务进度。队列由前端维护；开始处理时把任务交给后端，后端通过 job-event 回报。
//
// 分层：本文件与 selection / log / settings 是最底层的状态。模块表单经 RegionPicker → selection 依赖它，
// 所以这里不能导入 state/recipe 或 features/*，否则会形成 features/pipeline → 表单 → … → features/pipeline
// 的循环，求值顺序一变就报 “Cannot access 'DEFS' before initialization”。需要配方时由调用方传入。

import { create } from "zustand";
import {
  cancelTask,
  findSidecars,
  importPaths,
  restoreQueue,
  recoverQueueTasks,
  saveQueue,
  probeMedia,
  prioritizeTask,
  startJobs,
  stopJobs,
  type BatchTime,
  type ImportProgress,
  type ImportResult,
  type JobEvent,
  type MediaInfo,
  type OutputStats,
  type Recipe,
  type SavedTask,
  type TaskSpec,
  type TaskState,
} from "../lib/backend";
import { fileName, pathKey } from "../lib/format";
import { batchTime } from "../lib/nameTemplate";
import { isSimulated } from "../lib/simulated";
import { requireFfmpeg } from "./ffmpeg";
import { useLog } from "./log";
import { useSettings } from "./settings";

export interface QueueItem {
  id: string;
  path: string;
  name: string;
  sourceRoot: string | null;
  info: MediaInfo | null;
  /** 导入时探测失败的原因 */
  probeError: string | null;
  offline?: boolean;
  state: TaskState | "idle";
  percent: number;
  speed: number;
  output: string | null;
  /** 全部输出（裂变时有多个） */
  outputs: string[];
  /** 正在处理第几次裂变 / 共几次 */
  round: number;
  rounds: number;
  error: string | null;
  /** 关联的字幕（处理时烧录进画面）与封面（嵌入输出），queue.sidecar */
  subtitle: string | null;
  cover: string | null;
}

export interface AttachmentChange {
  id: string;
  path: string;
  kind: AttachmentKind;
  before: string | null;
  after: string | null;
}

export type AttachmentKind = "subtitle" | "cover";

/** 和实际提交共用队列序号、探测信息及跳过规则。 */
export function planBatch(items: QueueItem[], skipDone: boolean) {
  const tasks: TaskSpec[] = [];
  const skipped: { id: string; path: string; reason: string }[] = [];
  let unreadable = 0;
  let offline = 0;
  let completed = 0;
  let simulated = 0;
  items.forEach((item, index) => {
    if (isSimulated(item.id)) {
      simulated++;
      skipped.push({ id: item.id, path: item.path, reason: "模拟任务" });
    } else if (item.offline) {
      offline++;
      skipped.push({ id: item.id, path: item.path, reason: "素材离线" });
    } else if (item.probeError || (item.info && !item.info.video)) {
      unreadable++;
      skipped.push({ id: item.id, path: item.path, reason: `无法读取：${item.probeError ?? "没有视频轨道"}` });
    } else if (skipDone && item.state === "done") {
      completed++;
      skipped.push({ id: item.id, path: item.path, reason: "已完成" });
    } else tasks.push({
      id: item.id, path: item.path, sourceRoot: item.sourceRoot, info: item.info,
      number: index + 1, subtitle: item.subtitle, cover: item.cover,
    });
  });
  return { tasks, skipped, unreadable, offline, completed, simulated };
}

export type SortKey = "name" | "duration" | "size";

export interface RunStats {
  done: number;
  failed: number;
  cancelled: number;
}

export interface BatchResult {
  stats?: OutputStats[];
  id: string;
  path: string;
  state: TaskState | "skipped";
  reason: string | null;
  outputs: string[];
}

interface QueueState {
  exportSeed: number | null;
  includeDoneOnce: boolean;
  previewTime: BatchTime | null;
  items: QueueItem[];
  selected: Set<string>;
  /** 正在导入时的进度；total 为 0 表示正在展开文件夹 */
  importing: ImportProgress | null;
  running: boolean;
  stopRequested: boolean;
  lastRun: RunStats | null;
  results: BatchResult[];
  /** 本次运行已完成的输出（“完成后打开输出文件夹”用；完成后移除的任务也算在内） */
  runOutputs: string[];
  /** 本次（或上一次）运行包含的任务（状态栏、任务栏的总进度） */
  runIds: string[];

  addPaths: (paths: string[]) => Promise<void>;
  addImported: (result: ImportResult, missing?: Set<string>) => number;
  recoveryMessage: string | null;
  recovering: boolean;
  recover: (ids: string[], newRoot?: string) => Promise<void>;
  /** 设置 / 清除所选视频关联的字幕或封面。 */
  setAttachment: (ids: string[], kind: AttachmentKind, path: string | null) => void;
  attachmentChanges: AttachmentChange[] | null;
  loadingSidecars: boolean;
  finishReload: (changes: AttachmentChange[]) => void;
  retryProbe: (id: string) => Promise<void>;
  probing: Set<string>;
  reloadSidecars: () => Promise<void>;
  /** 读取上次保存的未完成任务（set.keep-queue）。 */
  restore: () => Promise<void>;
  remove: (ids: string[]) => void;
  clear: () => void;
  /** 连续选择（Shift）的起点 */
  anchor: string | null;
  /** single：只选这一行；toggle：加选 / 取消（Ctrl）；range：从锚点到这一行（Shift） */
  select: (id: string, mode: "single" | "toggle" | "range") => void;
  selectAll: (scope?: QueueItem[]) => void;
  invertSelection: (scope?: QueueItem[]) => void;
  clearSelection: () => void;
  setImportProgress: (progress: ImportProgress) => void;

  /** 把一个视频移到 index 位置（拖拽排序）。 */
  moveTo: (id: string, index: number) => void;
  /** 上移 / 下移所选（delta 为 -1 / 1）。 */
  moveSelected: (delta: -1 | 1) => void;
  /** 插队：把所选移到最前；处理中时等待的任务也会被后端提前。 */
  moveSelectedToTop: () => void;
  sortBy: (key: SortKey, descending: boolean) => void;

  /** 按给定配方处理队列（配方由调用方传入，见文件开头的分层说明）。 */
  start: (recipe: Recipe, scope?: "failed") => Promise<void>;
  stop: () => Promise<void>;
  cancel: (id: string) => Promise<void>;
  applyEvent: (event: JobEvent) => void;
}

let nextId = 1;
// 后端在探测编码器后才安装本批的运行句柄。等待期间的取消 / 停止要送到这一批。
let startingJobs: ReturnType<typeof startJobs> | null = null;
const newId = () => `t${Date.now().toString(36)}-${nextId++}`;

function patchItem(items: QueueItem[], id: string, patch: Partial<QueueItem>): QueueItem[] {
  return items.map((item) => (item.id === id ? { ...item, ...patch } : item));
}

export const useQueue = create<QueueState>((set, get) => ({
  exportSeed: null,
  includeDoneOnce: false,
  previewTime: null,
  items: [],
  selected: new Set(),
  importing: null,
  running: false,
  stopRequested: false,
  lastRun: null,
  results: [],
  runOutputs: [],
  runIds: [],
  anchor: null,
  recovering: false,
  recoveryMessage: null,

  addPaths: async (paths) => {
    if (paths.length === 0 || get().importing) return;
    // 导入要用 ffprobe 读取媒体信息：没有 FFmpeg 时指向下载入口，而不是逐个报“无法启动 ffprobe”
    if (!(await requireFfmpeg("导入视频"))) return;
    const log = useLog.getState();
    set({ importing: { done: 0, total: 0 } });
    try {
      const { recursive, autoSubtitle, autoCover } = useSettings.getState().settings;
      const result = await importPaths(paths, recursive, { subtitle: autoSubtitle, cover: autoCover });
      const added = get().addImported(result);
      const parts = [`导入 ${added} 个视频`];
      if (result.items.length > added) parts.push(`${result.items.length - added} 个已在队列中`);
      if (result.skipped > 0) parts.push(`跳过 ${result.skipped} 个非视频文件`);
      log.add("info", parts.join("，"));
      for (const error of result.errors) log.add("warn", `无法导入：${error}`);
    } catch (e) {
      log.add("error", `导入失败：${String(e)}`);
    } finally {
      set({ importing: null });
    }
  },

  addImported: (result, missing) => {
    const existing = new Set(get().items.map((item) => pathKey(item.path)));
    const fresh: QueueItem[] = [];
    for (const item of result.items) {
      const key = pathKey(item.path);
      if (existing.has(key)) continue;
      existing.add(key);
      if (item.error) useLog.getState().add("warn", `${fileName(item.path)}：${item.error}`);
      fresh.push({
        id: newId(),
        path: item.path,
        name: fileName(item.path),
        sourceRoot: item.sourceRoot,
        info: item.info,
        probeError: item.error,
        offline: missing?.has(item.path) ?? false,
        state: "idle",
        percent: 0,
        speed: 0,
        output: null,
        outputs: [],
        round: 0,
        rounds: 1,
        error: null,
        subtitle: item.subtitle ?? null,
        cover: item.cover ?? null,
      });
    }
    set({ items: [...get().items, ...fresh] });
    return fresh.length;
  },

  setAttachment: (ids, kind, path) => {
    const pick = new Set(ids);
    set({
      items: get().items.map((item) => (pick.has(item.id) ? { ...item, [kind]: path } : item)),
    });
  },

  attachmentChanges: null,
  loadingSidecars: false,
  reloadSidecars: async () => {
    if (get().loadingSidecars || get().attachmentChanges || get().running) return;
    const items = get().items.filter((i) => !i.offline && !isSimulated(i.id));
    if (!items.length) return;
    set({ loadingSidecars: true });
    try {
      const found = await findSidecars(items.map((i) => i.path), { subtitle: true, cover: true });
      const changes: AttachmentChange[] = [];
      items.forEach((item, index) => {
        const hit = found[index];
        if (!hit) return;
        for (const kind of ["subtitle", "cover"] as const) {
          if (item[kind] !== hit[kind]) changes.push({ id: item.id, path: item.path, kind, before: item[kind], after: hit[kind] });
        }
      });
      set({ attachmentChanges: changes });
    } catch (e) {
      useLog.getState().add("error", "重载同名字幕 / 封面失败：" + String(e));
    } finally {
      set({ loadingSidecars: false });
    }
  },
  finishReload: (changes) => {
    const byId = new Map<string, AttachmentChange[]>();
    for (const change of changes) {
      const group = byId.get(change.id) ?? [];
      group.push(change);
      byId.set(change.id, group);
    }
    set({ attachmentChanges: null, items: get().items.map((item) => {
      if (item.offline || get().running) return item;
      let next = item;
      for (const change of byId.get(item.id) ?? []) {
        if (item.path === change.path && item[change.kind] === change.before) next = { ...next, [change.kind]: change.after };
      }
      return next;
    }) });
  },
  probing: new Set(),
  retryProbe: async (id) => {
    const item = get().items.find((i) => i.id === id);
    if (!item || item.offline || isSimulated(id) || get().running || get().probing.has(id)) return;
    set({ probing: new Set(get().probing).add(id) });
    const apply = (info: MediaInfo | null, probeError: string | null) => set({ items: get().items.map((i) =>
      i.id === id && i.path === item.path && !i.offline ? { ...i, info, probeError } : i) });
    try {
      if (!(await requireFfmpeg("重新读取媒体信息"))) return;
      const info = await probeMedia(item.path);
      apply(info, info.video ? null : "没有视频轨道");
    } catch (e) {
      apply(null, String(e));
    } finally {
      const probing = new Set(get().probing);
      probing.delete(id);
      set({ probing });
    }
  },

  restore: async () => {
    const log = useLog.getState();
    try {
      const restored = await restoreQueue();
      for (const note of restored.notes) log.add("warn", note);
      const missing = new Set(restored.missing);
      const added = get().addImported({ items: restored.items, skipped: 0, errors: [] }, missing);
      if (added > 0) {
        const message = `已恢复 ${restored.items.length - missing.size} 项`;
        set({ recoveryMessage: message });
        log.add("info", `${message}，${missing.size} 项离线`);
      }
    } catch (e) {
      log.add("warn", `无法恢复上次的任务：${String(e)}`);
    }
  },

  recover: async (ids, newRoot) => {
    if (get().recovering || get().running) return;
    const wanted = new Set(ids);
    const rows = get().items.filter((i) => i.offline && wanted.has(i.id));
    if (!rows.length) return;
    set({ recovering: true });
    try {
      const result = await recoverQueueTasks(unfinishedTasks(rows), newRoot ?? null);
      const missing = new Set(result.missing);
      const found = new Map(rows.map((original, i) => [original.id, { original, hit: result.items[i] }]));
      const keys = new Set(get().items.map((i) => pathKey(i.path)));
      let count = 0;
      let conflicts = 0;
      const items = get().items.map((row) => {
        const match = found.get(row.id);
        if (!row.offline || !match || missing.has(row.path)) return row;
        const { original, hit } = match;
        if (pathKey(row.path) !== pathKey(hit.path) && keys.has(pathKey(hit.path))) {
          conflicts++;
          return row;
        }
        keys.add(pathKey(hit.path));
        count++;
        return {
          ...row, path: hit.path, name: fileName(hit.path), sourceRoot: hit.sourceRoot, info: hit.info,
          probeError: hit.error, offline: false,
          subtitle: row.subtitle === original.subtitle ? hit.subtitle : row.subtitle,
          cover: row.cover === original.cover ? hit.cover : row.cover,
        };
      });
      const message = `本次找回 ${count} 项${conflicts ? `（${conflicts} 项目标已在队列中）` : ""}`;
      set({ items, recoveryMessage: message });
      const log = useLog.getState();
      log.add("info", message);
      for (const note of result.notes) log.add("warn", note);
    } catch (e) {
      set({ recoveryMessage: `重新检测失败：${String(e)}` });
    } finally {
      set({ recovering: false });
    }
  },

  remove: (ids) => {
    const requested = new Set(ids);
    const drop = new Set<string>();
    for (const item of get().items) {
      if (!requested.has(item.id)) continue;
      if (item.state === "waiting") void get().cancel(item.id);
      else if (item.state !== "running") drop.add(item.id);
    }
    const selected = new Set([...get().selected].filter((id) => !drop.has(id)));
    const items = get().items.filter((item) => !drop.has(item.id));
    set({ items, selected, recoveryMessage: items.length ? get().recoveryMessage : null });
  },

  clear: () => {
    const running = get().items.filter((i) => i.state === "running" || i.state === "waiting");
    set({ items: running, selected: new Set(), recoveryMessage: null });
  },

  select: (id, mode) => {
    const { items, anchor } = get();
    if (mode === "range") {
      // 从锚点（上一次单选 / Ctrl 点选的行）到这一行连续选中，锚点不变
      const from = items.findIndex((i) => i.id === (anchor ?? id));
      const to = items.findIndex((i) => i.id === id);
      if (to < 0) return;
      const [a, b] = from < 0 ? [to, to] : [Math.min(from, to), Math.max(from, to)];
      set({ selected: new Set(items.slice(a, b + 1).map((i) => i.id)) });
      return;
    }
    const selected = new Set(mode === "toggle" ? get().selected : []);
    if (mode === "toggle" && selected.has(id)) selected.delete(id);
    else selected.add(id);
    set({ selected, anchor: id });
  },
  selectAll: (scope = get().items) => set({ selected: new Set(scope.map((i) => i.id)) }),
  invertSelection: (scope = get().items) => {
    const current = get().selected;
    set({ selected: new Set(scope.filter((i) => !current.has(i.id)).map((i) => i.id)) });
  },
  clearSelection: () => set({ selected: new Set() }),
  setImportProgress: (progress) => {
    if (get().importing) set({ importing: progress });
  },

  moveTo: (id, index) => {
    const items = [...get().items];
    const from = items.findIndex((i) => i.id === id);
    if (from < 0) return;
    const [moved] = items.splice(from, 1);
    items.splice(Math.max(0, Math.min(index, items.length)), 0, moved!);
    set({ items });
  },

  moveSelected: (delta) => {
    const { selected } = get();
    const items = [...get().items];
    // 向上移动时从前往后处理，向下时从后往前，保证多选整体移动
    const order = items.map((_, i) => i);
    if (delta > 0) order.reverse();
    for (const i of order) {
      const j = i + delta;
      const a = items[i];
      const b = items[j];
      if (!a || !b || !selected.has(a.id) || selected.has(b.id)) continue;
      items[i] = b;
      items[j] = a;
    }
    set({ items });
  },

  moveSelectedToTop: () => {
    const { items, selected, running } = get();
    const picked = items.filter((i) => selected.has(i.id));
    if (picked.length === 0) return;
    set({ items: [...picked, ...items.filter((i) => !selected.has(i.id))] });
    if (running) {
      // 后端每次把一个任务移到最前：倒序提交，最终顺序与界面一致
      const waiting = picked.filter((i) => i.state === "waiting" && !isSimulated(i.id)).reverse();
      for (const item of waiting) {
        prioritizeTask(item.id).catch((e) => useLog.getState().add("error", `插队失败：${String(e)}`));
      }
    }
  },

  sortBy: (key, descending) => {
    const value = (item: QueueItem): number => {
      if (key === "duration") return item.info?.duration ?? -1;
      return item.info?.size ?? -1;
    };
    const collator = new Intl.Collator("zh-CN", { numeric: true, sensitivity: "base" });
    const items = [...get().items].sort((a, b) => {
      const order = key === "name" ? collator.compare(a.name, b.name) : value(a) - value(b);
      return descending ? -order : order;
    });
    set({ items });
  },

  start: async (recipe, scope) => {
    if (get().running) return;
    if (!(await requireFfmpeg("开始处理"))) return;
    const { items, running } = get();
    if (running) return;
    const log = useLog.getState();
    const { settings } = useSettings.getState();

    const plan = planBatch(items, settings.skipDone && (scope === "failed" || !get().includeDoneOnce));
    const previous = get();
    const failed = new Set(previous.results.filter((r) => r.state === "failed").map((r) => r.id));
    const tasks = scope === "failed" ? plan.tasks.filter((t) => failed.has(t.id)) : plan.tasks;
    if (tasks.length === 0) {
      log.add("warn", items.length === 0 ? "队列为空" : "当前队列没有可处理的视频，请查看开始按钮上方的跳过原因");
      return;
    }
    const ids = new Set(tasks.map((t) => t.id));
    const previousItems = new Map(items.filter((i) => ids.has(i.id)).map((i) => [i.id, i]));
    const skipped = new Map(plan.skipped.map((i) => [i.id, i.reason]));
    const results: BatchResult[] = scope === "failed"
      ? previous.results.map((r) => ids.has(r.id) ? { ...r, state: "waiting", reason: null } : r)
      : items.map((i) => ({
          id: i.id, path: i.path, state: ids.has(i.id) ? "waiting" : "skipped",
          reason: skipped.get(i.id) ?? null, outputs: [],
        }));
    const exportSeed = get().exportSeed;
    const startedAt = get().previewTime ?? batchTime();
    set({
      running: true,
      includeDoneOnce: scope === "failed" && get().includeDoneOnce,
      previewTime: null,
      stopRequested: false,
      lastRun: null,
      results,
      runOutputs: [],
      runIds: [...ids],
      items: items.map((item) =>
        ids.has(item.id)
          ? {
              ...item,
              state: "waiting",
              percent: 0,
              speed: 0,
              output: null,
              outputs: [],
              round: 0,
              rounds: recipe.fission,
              error: null,
            }
          : item,
      ),
    });
    try {
      startingJobs = startJobs({
        ...(exportSeed === null ? {} : { seed: exportSeed }),
        tasks,
        recipe,
        settings,
        outputDir: settings.outputDir,
        startedAt,
      });
      const { seed } = await startingJobs;
      if (get().exportSeed === exportSeed) set({ exportSeed: null });
      log.add("debug", `随机种子：${seed}`);
    } catch (e) {
      log.add("error", `无法开始处理：${String(e)}`);
      set({
        running: false,
        includeDoneOnce: previous.includeDoneOnce,
        results: previous.results,
        lastRun: previous.lastRun,
        runOutputs: previous.runOutputs,
        runIds: previous.runIds,
        items: get().items.map((item) => {
          const before = previousItems.get(item.id);
          if (!before) return item;
          return { ...item, state: before.state, percent: before.percent, speed: before.speed,
            output: before.output, outputs: before.outputs, round: before.round, rounds: before.rounds, error: before.error };
        }),
      });
    } finally {
      startingJobs = null;
    }
  },

  stop: async () => {
    if (!get().running) return;
    set({ stopRequested: true });
    const active = (i: QueueItem) => i.state === "running" || i.state === "waiting";
    // 模拟的行（lib/simulated.ts）在前端取消；只有真实的任务才通知后端
    if (get().items.some((i) => active(i) && isSimulated(i.id))) {
      set({
        items: get().items.map((i) => (active(i) && isSimulated(i.id) ? { ...i, state: "cancelled", speed: 0 } : i)),
      });
      if (!get().items.some((i) => active(i) && !isSimulated(i.id))) {
        const count = (state: TaskState) => get().items.filter((i) => get().runIds.includes(i.id) && i.state === state).length;
        set({ running: false, lastRun: { done: count("done"), failed: count("failed"), cancelled: count("cancelled") } });
        return;
      }
    }
    try {
      if (startingJobs) await startingJobs;
      await stopJobs();
    } catch (e) {
      useLog.getState().add("error", `停止失败：${String(e)}`);
    }
  },

  cancel: async (id) => {
    if (isSimulated(id)) {
      set({ items: patchItem(get().items, id, { state: "cancelled", speed: 0 }) });
      return;
    }
    try {
      if (startingJobs) await startingJobs;
      if (!(await cancelTask(id))) {
        useLog.getState().add("warn", "任务已结束或已不在本批队列中，无法取消");
      }
    } catch (e) {
      useLog.getState().add("error", `取消失败：${String(e)}`);
    }
  },

  applyEvent: (event) => {
    switch (event.type) {
      case "outputStats":
        set({ results: get().results.map((r) => r.id === event.taskId ? { ...r, stats: [...(r.stats ?? []), event] } : r) });
        break;
      case "taskState": {
        const patch: Partial<QueueItem> = { state: event.state };
        if (event.state === "done") {
          patch.percent = 100;
          patch.output = event.output;
        }
        if (event.state === "done" || event.state === "failed" || event.state === "cancelled") {
          patch.outputs = event.outputs?.length ? event.outputs : event.output ? [event.output] : [];
          const outputs = patch.outputs;
          set({ results: get().results.map((r) => r.id === event.taskId ? {
            ...r, state: event.state, reason: event.error ?? null, outputs: [...new Set([...r.outputs, ...outputs])],
          } : r) });
        }
        if (event.state === "failed") patch.error = event.error;
        if (event.state === "running") patch.percent = 0;
        let items = patchItem(get().items, event.taskId, patch);
        if (event.state === "done") {
          set({ runOutputs: [...get().runOutputs, ...(patch.outputs ?? [])] });
          // set.remove-task：完成后从队列移除
          if (useSettings.getState().settings.removeFinished) {
            items = items.filter((item) => item.id !== event.taskId);
            const selected = new Set(get().selected);
            selected.delete(event.taskId);
            set({ selected });
          }
        }
        set({ items });
        break;
      }
      case "progress":
        set({
          items: patchItem(get().items, event.taskId, {
            percent: event.percent,
            speed: event.speed,
            round: event.round,
            rounds: event.rounds,
          }),
        });
        break;
      case "log":
        useLog.getState().add(event.level, event.message, event.taskId);
        break;
      case "runFinished":
        set({
          running: false,
          lastRun: { done: event.done, failed: event.failed, cancelled: event.cancelled },
        });
        break;
    }
  },
}));

/** 需要保存的任务：未完成的（已完成的不保存）。 */
export function unfinishedTasks(items: QueueItem[]): SavedTask[] {
  return items
    // 开发环境调试面板模拟的行不保存（lib/simulated.ts）
    .filter((item) => item.state !== "done" && !isSimulated(item.id))
    .map((item) => ({
      path: item.path,
      sourceRoot: item.sourceRoot,
      info: item.info,
      subtitle: item.subtitle,
      cover: item.cover,
      offline: item.offline,
    }));
}

let persistTimer: ReturnType<typeof setTimeout> | undefined;

/** set.keep-queue：队列变化时（防抖）保存未完成的任务；关闭该设置时删除保存的内容。返回取消订阅的函数。 */
export function persistQueue(): () => void {
  const save = () => {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      const keep = useSettings.getState().settings.keepQueue;
      saveQueue(keep ? unfinishedTasks(useQueue.getState().items) : []).catch((e) =>
        useLog.getState().add("warn", `保存未完成任务失败：${String(e)}`),
      );
    }, 800);
  };
  const stopQueue = useQueue.subscribe((state, prev) => {
    if (state.items !== prev.items) save();
  });
  const stopSettings = useSettings.subscribe((state, prev) => {
    if (state.settings.keepQueue !== prev.settings.keepQueue) save();
  });
  return () => {
    stopQueue();
    stopSettings();
  };
}
