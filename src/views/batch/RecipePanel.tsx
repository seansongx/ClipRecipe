import { useCallback, useEffect, useMemo, useRef, useState, type Ref } from "react";
import BatchDetails from "./BatchDetails";
import {
  Ellipsis,
  Eye,
  FileDown,
  FileUp,
  Play,
  Plus,
  RotateCcw,
  Square,
  Terminal,
} from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Switch } from "@/components/ui/switch";
import Hint from "@/components/Hint";
import NumberInput from "@/components/NumberInput";
import OutputPicker from "@/components/OutputPicker";
import { useShortcutLabels } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { planBatch, useQueue } from "@/state/queue";
import { moduleSummary, PIPELINE_DEFS, PREVIEW_EXCLUDED } from "@/features/pipeline";
import { moduleIcon } from "@/features/pipeline/icons";
import { PIPELINE_MODULES, groupBy, type Feature } from "@/features/registry";
import { isTauri, MAX_FISSION, previewCommand, type ModuleParams } from "@/lib/backend";
import { batchTime } from "@/lib/nameTemplate";
import { useLog } from "@/state/log";
import { usePreview } from "@/state/preview";
import { useRecipe } from "@/state/recipe";
import { getSelectedVideo, useSelectedVideo } from "@/state/selection";
import { useSettings } from "@/state/settings";

/** 背景音支持独立试听，其余模块按画面预览能力显示入口。 */
function canPreview(id: string): boolean {
  return !!PIPELINE_DEFS[id]?.Form && (["pipe.bgm", "pipe.speed", "pipe.intro-outro"].includes(id) || !PREVIEW_EXCLUDED.includes(id));
}

/**
 * 配方面板里列出的步骤：当前启用的 ∪ 本次会话里用户添加或开关过的（关掉开关后不会立刻消失，而是显示“已停用”）。
 * 整份替换配方（重置、导入：store 的 `revision` 变化）后重新按“已启用”计算，并调用 `onReplaced(新的可见步骤)`。
 */
function useVisibleSteps(
  modules: Record<string, ModuleParams>,
  revision: number,
  onReplaced: (visible: Feature[]) => void,
) {
  const [touched, setTouched] = useState<ReadonlySet<string>>(() => new Set());
  const [seenRevision, setSeenRevision] = useState(revision);
  let current = touched;
  let replaced = false;
  if (revision !== seenRevision) {
    // 渲染中调整状态（React 的“根据属性变化调整状态”写法），不用等 effect 再渲染一次
    setSeenRevision(revision);
    current = new Set();
    setTouched(current);
    replaced = true;
  }
  const visible = PIPELINE_MODULES.filter((m) => modules[m.id]?.enabled || current.has(m.id));
  if (replaced) onReplaced(visible);
  const touch = (id: string) => setTouched((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
  return { visible, touch };
}

/**
 * 展开卡片是 secondary 底：输入框、下拉框默认是半透明底，压在 secondary 上占位符对比不够，
 * 卡片里改为不透明的 card 底（与设计稿一致）。分段选择自带不透明的 background 底（轨道 / 小块），不用在这里改。
 */
const CARD_CONTROLS = [
  "[&_[data-slot=input]]:bg-card",
  "[&_[data-slot=input-group]]:bg-card",
  "[&_[data-slot=textarea]]:bg-card",
  "[&_[data-slot=select-trigger]]:bg-card",
].join(" ");

function ModulePreviewButton({ id }: { id: string }) {
  const video = useSelectedVideo();
  return (
    <div className="mt-3 flex items-center gap-2">
      <Hint label={video ? `只启用此步骤，预览「${video.item.name}」` : "先在队列中添加视频"} disabledTrigger>
        <Button
          variant="outline"
          onClick={() => usePreview.getState().previewPipeline(id)}
          disabled={!isTauri || !video}
        >
          {id === "pipe.bgm" ? "试听 5 秒" : <><Eye /> 预览此步骤</>}
        </Button>
      </Hint>
      {video && <span className="min-w-0 truncate text-muted-foreground">{video.item.name}</span>}
    </div>
  );
}

function ModuleRow({
  feature,
  open,
  onToggleOpen,
  onToggleEnabled,
  scrollIntoView,
  onScrolled,
}: {
  feature: Feature;
  open: boolean;
  onToggleOpen: () => void;
  onToggleEnabled: (on: boolean) => void;
  /** 刚从“添加步骤”加入：渲染后滚动到可见，然后调用 onScrolled */
  scrollIntoView: boolean;
  onScrolled: () => void;
}) {
  const params = useRecipe((s) => s.recipe.modules[feature.id]);
  const updateModule = useRecipe((s) => s.updateModule);
  const def = PIPELINE_DEFS[feature.id];
  const planned = feature.status === "planned";
  const enabled = params?.enabled ?? false;
  const Form = def?.Form;
  const Icon = moduleIcon(feature.id);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!scrollIntoView) return;
    // 等展开的表单排好版再滚动；nearest：整行放得下时整行可见，放不下时标题行对齐顶端
    const frame = requestAnimationFrame(() => {
      box.current?.scrollIntoView({ block: "nearest" });
      onScrolled();
    });
    return () => cancelAnimationFrame(frame);
  }, [scrollIntoView, onScrolled]);

  return (
    // 展开的步骤是一张卡片：primary 描边（选中态不只靠底色深浅）+ secondary 底；卡片里的控件见 CARD_CONTROLS
    <Collapsible
      ref={box}
      open={open}
      onOpenChange={onToggleOpen}
      className={cn("rounded-lg border", open ? "border-primary bg-secondary" : "border-transparent")}
    >
      <div className={cn("flex items-center gap-2.5 rounded-md pr-2", !open && "hover:bg-muted/50")}>
        <CollapsibleTrigger className="flex min-w-0 flex-1 items-center gap-2.5 rounded-md py-1.5 pl-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <span
            aria-hidden
            className={cn(
              "grid size-6.5 shrink-0 place-items-center rounded-md [&_svg]:size-3.5",
              open ? "bg-primary/15 text-primary-ink" : "bg-secondary text-muted-foreground",
              !enabled && !open && "opacity-60",
            )}
          >
            <Icon />
          </span>
          <span className="min-w-0 flex-1">
            <span className={cn("flex items-center gap-1.5", open && "font-semibold", !enabled && "text-muted-foreground")}>
              {feature.name}
              {planned && <Badge variant="secondary">规划中</Badge>}
            </span>
            <span className="block truncate text-muted-foreground">
              {enabled ? moduleSummary(feature.id, params) : "已停用"}
            </span>
          </span>
        </CollapsibleTrigger>
        <Switch
          checked={enabled}
          disabled={planned && !enabled}
          aria-label={feature.name}
          onCheckedChange={onToggleEnabled}
        />
      </div>
      <CollapsibleContent className={cn("px-3 pt-1.5 pb-3", CARD_CONTROLS)}>
        {Form && params ? (
          <Form value={params} onChange={(patch) => updateModule(feature.id, patch)} />
        ) : (
          <p className="py-1 text-muted-foreground">参数表单尚未实现。</p>
        )}
        {canPreview(feature.id) && <ModulePreviewButton id={feature.id} />}
      </CollapsibleContent>
    </Collapsible>
  );
}

/** 列表末尾的“添加步骤”：按 registry 的分组列出还没显示的模块。 */
function AddStepMenu({ hidden, onAdd }: { hidden: Feature[]; onAdd: (id: string) => void }) {
  const groups = groupBy(hidden);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="outline"
            className="mt-1.5 h-8 w-full gap-1.5 rounded-md border-dashed border-input bg-transparent text-muted-foreground hover:bg-muted/50 dark:bg-transparent"
          />
        }
      >
        <Plus /> 添加步骤
        <span className="font-normal">还有 {hidden.length} 个</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-auto min-w-56">
        {groups.map(([group, features], i) => (
          <DropdownMenuGroup key={group}>
            {i > 0 && <DropdownMenuSeparator />}
            <DropdownMenuLabel>{group}</DropdownMenuLabel>
            {features.map((feature) => (
              <DropdownMenuItem
                key={feature.id}
                disabled={feature.status === "planned"}
                onClick={() => onAdd(feature.id)}
              >
                <span className="flex min-w-0 flex-col">
                  <span>{feature.name}</span>
                  <span className="text-muted-foreground">{feature.summary}</span>
                </span>
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface OutputDropProps {
  /** 输出位置输入框的容器：窗口级拖放据此判断是否落在输出位置上（views/batch/useWindowDrop.ts） */
  outputBox: Ref<HTMLDivElement>;
  outputDropTarget: boolean;
}

/** 裂变次数、输出位置与开始 / 停止。 */
function RecipeFooter({ outputBox, outputDropTarget }: OutputDropProps) {
  const fission = useRecipe((s) => s.recipe.fission);
  const setFission = useRecipe((s) => s.setFission);
  const fissionFolder = useSettings((s) => s.settings.fissionFolder);
  const items = useQueue((s) => s.items);
  const running = useQueue((s) => s.running);
  const skipDone = useSettings((s) => s.settings.skipDone);
  const exportSeed = useQueue((s) => s.exportSeed);
  const includeDone = useQueue((s) => s.includeDoneOnce);
  const plan = useMemo(() => planBatch(running ? [] : items, skipDone && !includeDone), [items, skipDone, running, includeDone]);
  const importing = useQueue((s) => s.importing);
  const { start, stop } = useQueue.getState();
  const keys = useShortcutLabels();

  return (
    // Hint 的 disabledTrigger 把按钮包在一层 inline-flex 的 span 里（只有文字那么宽）：在底部改为块级 flex，
    // 让“开始处理”和“停止”一样占满整行
    <footer className="flex flex-col gap-2.5 border-t px-4 pt-3 pb-3.5 *:data-[slot=hint-wrapper]:flex">
      <div className="flex items-center gap-2.5">
        <span className="text-muted-foreground">裂变次数</span>
        <NumberInput value={fission} onChange={setFission} min={1} max={MAX_FISSION} integer className="w-16" label="裂变次数" />
        <span className="min-w-0 flex-1 text-muted-foreground">
          {fission > 1
            ? `每个视频输出 ${fission} 个，放在视频同名文件夹${fissionFolder ? "的“第 x 次裂变”子文件夹" : ""}中`
            : "每个视频输出 1 个"}
        </span>
      </div>
      <OutputPicker boxRef={outputBox} dropTarget={outputDropTarget} />
      {!running && items.length > 0 && (
        <p className="text-muted-foreground">
          处理 {plan.tasks.length} 个，预计输出 {plan.tasks.length * fission} 个
          {plan.completed > 0 && ` · 跳过已完成 ${plan.completed} 个`}
          {plan.unreadable > 0 && ` · 无法读取 ${plan.unreadable} 个`}
          {plan.offline > 0 && ` · 素材离线 ${plan.offline} 个`}
          {plan.simulated > 0 && ` · 模拟任务 ${plan.simulated} 个`}
        </p>
      )}
      {!running && exportSeed !== null && <button type="button" className="text-left text-xs underline" onClick={() => useQueue.setState({ exportSeed: null })}>首轮使用预览种子 {exportSeed} · 取消</button>}
      {!running && skipDone && items.some((i) => i.state === "done") && (
        <label className="flex items-center gap-2 text-xs">
          <Checkbox aria-label="仅本次重新处理已完成项" checked={includeDone} onCheckedChange={(checked) => useQueue.setState({ includeDoneOnce: checked })} />
          仅本次重新处理已完成项
        </label>
      )}
      {!running && items.length > 0 && <BatchDetails plan={plan} />}
      {running ? (
        <Hint label="停止处理" keys={keys.stop}>
          <Button variant="outline" size="xl" onClick={() => void stop()} className="w-full">
            <Square /> 停止
          </Button>
        </Hint>
      ) : (
        <Hint label="按当前配方处理队列" keys={keys.start} disabledTrigger>
          <Button
            size="xl"
            onClick={() => void start(useRecipe.getState().recipe)}
            disabled={!isTauri || plan.tasks.length === 0 || !!importing}
            className="w-full"
          >
            <Play /> 开始处理
          </Button>
        </Hint>
      )}
    </footer>
  );
}

/** 在处理记录里显示选中（或第一个）视频将执行的 FFmpeg 命令。 */
async function showCommand() {
  const log = useLog.getState();
  const video = getSelectedVideo();
  if (!video) {
    log.add("warn", "队列为空，无法生成命令");
    return;
  }
  const { settings } = useSettings.getState();
  try {
    const preview = await previewCommand({
      path: video.item.path,
      info: video.item.info,
      recipe: useRecipe.getState().recipe,
      settings,
      outputDir: settings.outputDir,
      number: video.number,
      startedAt: batchTime(),
    });
    log.add("info", `「${video.item.name}」的处理命令（编码器 ${preview.encoder}）：\n${preview.commandLine}`);
    for (const warning of preview.warnings) log.add("warn", warning);
  } catch (e) {
    log.add("error", `生成命令失败：${String(e)}`);
  }
}

/** 标题区：导入、导出，“更多”里是查看命令与重置（pipe.reset，二次确认）。 */
function RecipeHeader() {
  const { importFile, exportFile, reset } = useRecipe.getState();
  // 受控：shadcn（Base UI）的 AlertDialogAction 只是按钮，不会自己关闭对话框
  const [resetOpen, setResetOpen] = useState(false);

  return (
    <header className="flex h-12 shrink-0 items-center gap-1 pr-2.5 pl-4">
      <h2 className="mr-auto text-sm font-semibold">配方</h2>
      <Hint label="从配方文件导入全部参数（也可以把配方文件拖进窗口）" disabledTrigger>
        <Button variant="ghost" size="icon" className="text-muted-foreground" aria-label="导入配方" onClick={() => void importFile()} disabled={!isTauri}>
          <FileUp />
        </Button>
      </Hint>
      <Hint label="把当前全部参数保存为配方文件" disabledTrigger>
        <Button variant="ghost" size="icon" className="text-muted-foreground" aria-label="导出配方" onClick={() => void exportFile()} disabled={!isTauri}>
          <FileDown />
        </Button>
      </Hint>
      <DropdownMenu>
        <Hint label="更多">
          <DropdownMenuTrigger render={<Button variant="ghost" size="icon" className="text-muted-foreground" aria-label="更多" />}>
            <Ellipsis />
          </DropdownMenuTrigger>
        </Hint>
        <DropdownMenuContent align="end" className="w-auto min-w-40">
          <DropdownMenuItem onClick={() => void showCommand()} disabled={!isTauri}>
            <Terminal /> 查看命令
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => setResetOpen(true)}>
            <RotateCcw /> 重置…
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog open={resetOpen} onOpenChange={setResetOpen}>
        <AlertDialogContent size="sm">
          <AlertDialogHeader>
            <AlertDialogTitle>参数重置</AlertDialogTitle>
            <AlertDialogDescription>确定把全部参数恢复为默认值吗？重置后可撤销，直至下次修改配方。</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                reset();
                setResetOpen(false);
              }}
            >
              确定
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </header>
  );
}

/** 配方面板：只列出用到的步骤（开关 + 名称 + 当前取值），点击展开参数表单；末尾“添加步骤”。 */
export default function RecipePanel({ outputBox, outputDropTarget }: OutputDropProps) {
  const modules = useRecipe((s) => s.recipe.modules);
  const setEnabled = useRecipe((s) => s.setEnabled);
  const [openId, setOpenId] = useState<string | null>("pipe.fps");
  const [scrollId, setScrollId] = useState<string | null>(null);
  const revision = useRecipe((s) => s.revision);
  const { visible, touch } = useVisibleSteps(modules, revision, (next) => {
    // 原先展开的步骤不再列出时收起，免得它以后再出现时自动展开
    if (openId && !next.some((m) => m.id === openId)) setOpenId(null);
  });
  const imported = useRecipe((s) => s.imported);
  const canUndo = useRecipe((s) => !!s.beforeReset);
  const importError = useRecipe((s) => s.importError);
  const enabledCount = PIPELINE_MODULES.filter((m) => modules[m.id]?.enabled).length;
  const hidden = PIPELINE_MODULES.filter((m) => !visible.includes(m));

  const clearScroll = useCallback(() => setScrollId(null), []);

  const add = (id: string) => {
    setEnabled(id, true);
    touch(id);
    setOpenId(id);
    setScrollId(id);
  };

  return (
    <aside className="flex w-[380px] shrink-0 flex-col border-l bg-card">
      <RecipeHeader />
      {canUndo && <Button variant="outline" size="sm" onClick={useRecipe.getState().undoReset}>撤销配方重置</Button>}
      {imported && <details className="px-4 pb-2 text-xs">
        <summary>已导入配方 · 启用 {Object.values(modules).filter((m) => m.enabled).length} 步 · {imported.warnings.length ? "有兼容性提示" : "兼容"}</summary>
        <p className="break-all">{imported.path}</p>
        <p>{PIPELINE_MODULES.filter((m) => modules[m.id]?.enabled).map((m) => m.name).join("、") || "无启用步骤"}</p>
        {imported.warnings.map((w, i) => <p key={i}>{w}</p>)}
      </details>}
      {importError && <p role="alert" className="px-4 pb-2 text-xs text-destructive">{importError}</p>}
      <ScrollArea className="min-h-0 flex-1">
        <div className="flex flex-col gap-0.5 px-2 pb-2">
          <p className="px-2 pb-1.5 text-muted-foreground">已启用 {enabledCount} 个步骤</p>
          {visible.map((feature) => (
            <ModuleRow
              key={feature.id}
              feature={feature}
              open={openId === feature.id}
              onToggleOpen={() => setOpenId(openId === feature.id ? null : feature.id)}
              onToggleEnabled={(on) => {
                touch(feature.id);
                setEnabled(feature.id, on);
              }}
              scrollIntoView={scrollId === feature.id}
              onScrolled={clearScroll}
            />
          ))}
          {hidden.length > 0 && <AddStepMenu hidden={hidden} onAdd={add} />}
        </div>
      </ScrollArea>
      <RecipeFooter outputBox={outputBox} outputDropTarget={outputDropTarget} />
    </aside>
  );
}
