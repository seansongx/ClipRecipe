// 独立工具工作区（工具箱右栏）：参数表单、处理对象（队列视频 / 文件夹）、输出位置、逐项进度与处理记录。
// 在工具箱里选中工具，或从批量队列（工具栏“工具”菜单、行右键菜单）跳转过来时显示；切换工具不会中断运行。
//
// 结构：ToolWorkspace（外壳：标题与说明，不依赖工具定义）→ WorkspaceBody（按需加载工具定义，加载中 / 失败的状态）
// → LoadedToolBody（拿到定义 def 与参数 value 之后的全部内容：参数表单、处理对象、输出位置、进度、底栏）。
// 需要工具定义的功能（如预览：def.preview 为 true 时底栏有“预览”按钮）加在 LoadedToolBody 里。
// 文件夹可以拖到“处理对象”的文件夹输入框和输出位置上（批量处理页的窗口级拖放只在批量处理页挂载）。
// 宽度够时参数表单与其余内容左右两列，否则上下两段（容器查询）。

import { useCallback, useMemo, useState } from "react";
import { CircleAlert, Eye, Play, RotateCcw, Square, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import ChoiceGroup from "@/components/ChoiceGroup";
import { FfmpegMissingBanner } from "@/components/FfmpegDownload";
import FolderInput from "@/components/FolderInput";
import FailureNote from "@/components/FailureNote";
import Hint from "@/components/Hint";
import OutputPicker from "@/components/OutputPicker";
import { useFolderDrop } from "@/components/useFolderDrop";
import type { BitrateParams } from "@/features/pipeline/bitrate";
import { TOOLS, type Feature } from "@/features/registry";
import { toolDefaults, useToolDef } from "@/features/tools";
import type { ToolDef } from "@/features/tools/types";
import { isTauri, type Range } from "@/lib/backend";
import OutputFiles from "@/components/OutputFiles";
import { cn } from "@/lib/utils";
import { previewToolPlan, type StartToolRequest, type ToolPlanRow } from "@/lib/tools";
import type { LogEntry } from "@/state/log";
import { useQueue } from "@/state/queue";
import { useRecipe } from "@/state/recipe";
import { usePreview } from "@/state/preview";
import { useSettings } from "@/state/settings";
import { videosInScope, isToolReady, useTools, type ToolRunItem, type VideoScope } from "@/state/tools";
import LogPanel from "../batch/LogPanel";
import { CutReview } from "./SilenceAudition";
import { TOOL_STATE_TONE, toolItemPercent, toolItemStatus } from "./itemStatus";

/** 还不能用的工具的状态徽标文字（可用是常态，不加徽标）。 */
export const STATUS_LABEL: Record<Exclude<Feature["status"], "done">, string> = {
  planned: "规划中",
  wip: "开发中",
};

/** 工具列表里的标签与右侧工作区（tabpanel）的关联。 */
export const TOOL_PANEL_ID = "tool-workspace";
export const toolTabId = (id: string) => `tool-tab-${id}`;

/** 拖放目标“输出位置”的键；文件夹输入的键为 `folder:<键>`。 */
const OUTPUT_DROP = "output";
const folderDrop = (key: string) => `folder:${key}`;

function rangeText(range: Range | undefined, unit: string): string {
  if (!range) return "";
  return range.min === range.max ? `${range.min}${unit}` : `${range.min}～${range.max}${unit}`;
}

/** 工具沿用批量处理的码率设置（pipe.bitrate），这里说明当前是什么。 */
function useBitrateNote(): string {
  const bitrate = useRecipe((s) => s.recipe.modules["pipe.bitrate"]) as Partial<BitrateParams> | undefined;
  if (!bitrate?.enabled) return "沿用源视频码率，过低时提高到保证画质的下限";
  return bitrate.mode === "fixed" ? `固定 ${rangeText(bitrate.kbps, " kbps")}` : `源码率 × ${rangeText(bitrate.multiplier, "")}`;
}

function SectionTitle({ children }: { children: string }) {
  return <h3 className="mb-2 text-xs font-medium text-muted-foreground">{children}</h3>;
}

/** 处理对象：队列视频（选中 / 全部）与工具声明的文件夹。 */
function Inputs({
  def,
  dropBox,
  dropHover,
}: {
  def: ToolDef;
  dropBox: ReturnType<typeof useFolderDrop>["dropBox"];
  dropHover: string | null;
}) {
  const items = useQueue((s) => s.items);
  const selected = useQueue((s) => s.selected);
  const scope = useTools((s) => s.scope);
  const folders = useTools((s) => s.folders[def.id]);
  const error = useTools((s) => s.startError);
  const { setScope, setFolder } = useTools.getState();
  const selectedCount = items.filter((i) => selected.has(i.id)).length;
  return (
    <div className="space-y-2">
      <SectionTitle>处理对象</SectionTitle>
      {def.inputs.videos && (
        <div className="flex flex-wrap items-center gap-2">
          <ChoiceGroup<VideoScope>
            label="处理范围"
            value={scope}
            onChange={setScope}
            options={[
              { value: "selected", label: `队列中选中的 ${selectedCount} 个` },
              { value: "all", label: `队列中全部 ${items.length} 个` },
            ]}
          />
          {(scope === "selected" ? selectedCount : items.length) === 0 && (
            <span className="flex items-center gap-1 text-xs text-warning">
              <CircleAlert className="size-3" /> {items.length === 0 ? "队列为空，请先在“批量处理”中添加视频" : "没有选中的视频"}
            </span>
          )}
        </div>
      )}
      {def.inputs.folders.map((slot) => (
        <FolderInput
          key={slot.key}
          label={slot.label}
          errorId={error?.toolId === def.id && error.folder === slot.key ? "tool-start-error" : undefined}
          value={folders?.[slot.key] ?? ""}
          onChange={(path) => setFolder(def.id, slot.key, path)}
          placeholder="选择、粘贴或拖入文件夹"
          boxRef={dropBox(folderDrop(slot.key))}
          dropTarget={dropHover === folderDrop(slot.key)}
        />
      ))}
    </div>
  );
}

function PlanResults({ request }: { request: StartToolRequest }) {
  const [rows, setRows] = useState<ToolPlanRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function refresh() {
    setBusy(true);
    setError("");
    setRows(null);
    try { setRows(await previewToolPlan(request)); }
    catch (e) { setError(String(e)); }
    finally { setBusy(false); }
  }
  return <div className="space-y-1 text-xs">
    <Button variant="outline" size="sm" disabled={!isTauri || busy} onClick={() => void refresh()}>{busy ? "正在预检…" : "查看处理计划"}</Button>
    {error && <p role="alert">{error}</p>}
    {rows && <div role="status" className="max-h-44 overflow-auto break-all">
      {!rows.length && "当前范围没有可处理的视频"}
      {rows.map((row, index) => <details key={index} open={rows.length === 1}>
        <summary>{row.label} · {row.notes.join("；")}</summary>
        {!!row.inputs.length && <ol className="list-inside list-decimal">{row.inputs.map((path,i) => <li key={i}>{path}</li>)}</ol>}
      </details>)}
    </div>}
  </div>;
}

function ToolPlan({ id, params }: { id: string; params: StartToolRequest["params"] }) {
  const items = useQueue((s) => s.items);
  const selected = useQueue((s) => s.selected);
  const scope = useTools((s) => s.scope);
  const folders = useTools((s) => s.folders[id]);
  const seed = useTools((s) => s.avMuxSeed);
  const settings = useSettings((s) => s.settings);
  const request = { tool: id, params, videos: id === "tool.folder-merge" ? [] : videosInScope(items, selected, scope),
    folders: folders ?? {}, seed, settings, outputDir: settings.outputDir, bitrate: null };
  return <PlanResults key={JSON.stringify(request)} request={request} />;
}

function ItemRow({ item, active }: { item: ToolRunItem; active: boolean }) {
  const cancelItem = useTools((s) => s.cancelItem);
  const running = item.state === "running" || item.state === "waiting";
  return (
    <li className="group flex items-start gap-2 px-3 py-2">
      <div className="min-w-0 flex-1">
        <Hint label={item.inputs.join("\n")} side="bottom" align="start">
          <p className="truncate text-xs">{item.label}</p>
        </Hint>
        {(item.state === "running" || item.state === "done") && (
          <Progress
            value={toolItemPercent(item)}
            className="mt-1"
          />
        )}
        {item.state === "failed" && item.error && (
          <FailureNote name={item.label} error={item.error} taskId={item.id} />
        )}
        {item.outputs.length > 0 && <OutputFiles paths={item.outputs} />}
      </div>
      <span className={cn("shrink-0 text-xs tabular-nums", TOOL_STATE_TONE[item.state])}>{toolItemStatus(item)}</span>
      {active && running && (
        <Hint label="取消此项">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={`取消 ${item.label}`}
            onClick={() => void cancelItem(item.id)}
            className="-my-0.5"
          >
            <X />
          </Button>
        </Hint>
      )}
    </li>
  );
}

/** 拿到工具定义后的对话框内容。 */
function LoadedToolBody({ def }: { def: ToolDef }) {
  const id = def.id;
  const run = useTools((s) => s.run);
  const startError = useTools((s) => s.startError);
  const params = useTools((s) => s.params[id]);
  const { setParams, resetParams, setFolder, start, stop } = useTools.getState();
  const bitrateNote = useBitrateNote();
  const { hover: dropHover, dropBox } = useFolderDrop((key, folder) => {
    if (key === OUTPUT_DROP) useSettings.getState().update({ outputDir: folder });
    else setFolder(id, key.slice(folderDrop("").length), folder);
  });

  const ready = isToolReady(id);
  const thisRun = run && run.toolId === id ? run : null;
  const otherRunning = !!run?.running && run.toolId !== id;
  const otherName = otherRunning ? TOOLS.find((t) => t.id === run?.toolId)?.name : null;
  const logFrom = thisRun?.logFrom;
  const logFilter = useCallback((entry: LogEntry) => logFrom !== undefined && entry.id > logFrom, [logFrom]);
  const value = useMemo(() => params ?? toolDefaults(id), [params, id]);
  const Form = def.Form;

  return (
    <>
      <div className="@container min-h-0 flex-1">
        <div className="flex h-full flex-col gap-4 px-6 pb-4 @2xl:flex-row @2xl:gap-6">
          {/* 两列等分（参数列不窄于 340px）：参数说明文字不至于被折成很短的几行 */}
          <section className="flex min-h-0 flex-1 flex-col @2xl:min-w-[340px]">
            <header className="flex items-center gap-2 pb-2">
              <SectionTitle>参数</SectionTitle>
              {Form && (
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => resetParams(id)}
                  disabled={thisRun?.running}
                  className="ml-auto"
                >
                  <RotateCcw /> 恢复默认
                </Button>
              )}
            </header>
            <ScrollArea className="min-h-0 flex-1">
              <div className="pr-3 pb-2">
                {Form ? (
                  <Form value={value} onChange={(patch) => setParams(id, patch)} />
                ) : (
                  <p className="py-6 text-xs text-muted-foreground">该工具尚未实现，敬请期待。</p>
                )}
                {["tool.split", "tool.smart-trim", "tool.remove-still"].includes(id) && <CutReview tool={id} params={value} />}
              </div>
            </ScrollArea>
          </section>

          <section className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
            <div className="space-y-4">
              <Inputs def={def} dropBox={dropBox} dropHover={dropHover} />
              {["tool.merge", "tool.folder-merge", "tool.remux", "tool.subtitle-extract"].includes(id) && <ToolPlan id={id} params={value} />}
              <div>
                <SectionTitle>输出位置</SectionTitle>
                <OutputPicker boxRef={dropBox(OUTPUT_DROP)} dropTarget={dropHover === OUTPUT_DROP} />
                <p className="mt-1.5 text-xs text-muted-foreground">
                  与批量处理共用输出位置；视频码率沿用批量处理的“码率”设置（当前：{bitrateNote}）。
                </p>
              </div>
            </div>
            <div className="min-h-0 flex-1 overflow-hidden rounded-lg border bg-card">
              <ScrollArea className="h-full">
                {thisRun && thisRun.items.length > 0 ? (
                  <ul className="divide-y">
                    {thisRun.items.map((item) => (
                      <ItemRow key={item.id} item={item} active={thisRun.running} />
                    ))}
                  </ul>
                ) : (
                  <p className="px-4 py-6 text-xs text-muted-foreground">
                    {thisRun?.running ? "正在准备…" : "点击“开始”后在这里显示每一项的进度与结果"}
                  </p>
                )}
              </ScrollArea>
            </div>
            <LogPanel filter={logFilter} className="mx-0 mb-0 rounded-lg" bodyClassName="h-28" />
          </section>
        </div>
      </div>

      <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t bg-card px-6 py-3">
        {startError?.toolId === id && (
          <p role="alert" id="tool-start-error" className="w-full text-xs text-destructive">{startError.message}</p>
        )}
        <span className="text-xs text-muted-foreground tabular-nums">
          {otherRunning
            ? `“${otherName ?? ""}”正在运行，结束后才能开始新的工具`
            : thisRun?.summary
              ? `上次：完成 ${thisRun.summary.done} · 失败 ${thisRun.summary.failed} · 取消 ${thisRun.summary.cancelled}${thisRun.summary.skipped ? ` · 跳过 ${thisRun.summary.skipped}` : ""}`
              : ""}
        </span>
        <div className="flex items-center gap-2">
          {def.preview && def.inputs.videos && (
            <Hint label="用当前参数处理当前视频的几秒低清片段，在预览窗口播放">
              <Button
                variant="outline"
                size="xl"
                onClick={() => usePreview.getState().previewTool(id, value)}
                disabled={!isTauri || !ready}
              >
                <Eye /> 预览
              </Button>
            </Hint>
          )}
          <RunButton
            running={!!thisRun?.running}
            onStart={() => void start()}
            onStop={() => void stop()}
            disabled={!isTauri || !ready || otherRunning}
            disabledReason={!isTauri ? "需要在桌面应用中使用" : !ready ? "该工具尚未实现" : undefined}
          />
        </div>
      </footer>
    </>
  );
}

function RunButton({
  running,
  onStart,
  onStop,
  disabled,
  disabledReason,
}: {
  running: boolean;
  onStart: () => void;
  onStop: () => void;
  disabled: boolean;
  disabledReason: string | undefined;
}) {
  return running ? (
    <Button variant="outline" size="xl" onClick={onStop}>
      <Square /> 停止
    </Button>
  ) : (
    <Hint label={disabledReason ?? null} disabledTrigger>
      <Button size="xl" onClick={onStart} disabled={disabled}>
        <Play /> 开始
      </Button>
    </Hint>
  );
}

/** 按需加载工具定义；加载中显示转圈，失败时可重试。 */
function WorkspaceBody({ id }: { id: string }) {
  const { def, error, retry } = useToolDef(id);
  if (def) return <LoadedToolBody def={def} />;
  return (
    <div className="grid min-h-0 flex-1 place-items-center text-xs text-muted-foreground">
      {error ? (
        <div className="space-y-2 text-center">
          <p className="text-destructive">无法加载该工具：{error}</p>
          <Button variant="outline" size="sm" onClick={retry}>
            重试
          </Button>
        </div>
      ) : (
        <span className="flex items-center gap-2">
          <Spinner className="size-4" /> 正在加载…
        </span>
      )}
    </div>
  );
}

function ToolHeader({ feature }: { feature: Feature }) {
  return (
    <header className="shrink-0 px-6 pt-5 pb-4">
      <h2 className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xl font-semibold">
        {feature.name}
        <Badge variant="secondary">{feature.group}</Badge>
        {feature.status !== "done" && <Badge variant="outline">{STATUS_LABEL[feature.status]}</Badge>}
      </h2>
      <p className="mt-1 text-xs text-muted-foreground">{feature.summary}</p>
    </header>
  );
}

export default function ToolWorkspace({ id }: { id: string }) {
  const feature = TOOLS.find((t) => t.id === id);
  if (!feature) return null;

  return (
    <div
      data-tool-workspace={id}
      role="tabpanel"
      id={TOOL_PANEL_ID}
      aria-labelledby={toolTabId(id)}
      className="flex h-full min-w-0 flex-col"
    >
      <FfmpegMissingBanner />
      <ToolHeader feature={feature} />
      <WorkspaceBody key={id} id={id} />
    </div>
  );
}
