import { useEffect, useState } from "react";
import { RefreshCw, TriangleAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import Hint from "@/components/Hint";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { Spinner } from "@/components/ui/spinner";
import { formatDuration } from "@/lib/format";
import { mediaUrl } from "@/lib/backend";
import ChoiceGroup from "@/components/ChoiceGroup";
import { moduleName, stepName, usePreview } from "@/state/preview";
import { useRecipe } from "@/state/recipe";
import { useSettings } from "@/state/settings";
import type { SpeedParams } from "@/features/pipeline/speed";
import NumberInput from "./NumberInput";
import PreviewExclusions from "./PreviewExclusions";

/** 预览窗口：显示预览片段或播放源视频。由 state/preview.ts 控制，在 App 中挂载一次。 */
export default function PreviewModal() {
  const open = usePreview((s) => s.open);
  const close = usePreview((s) => s.close);
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close()}>
      {open && <PreviewDialog />}
    </Dialog>
  );
}

function PreviewDialog() {
  const { mode, item, status, percent, url, result, error, start, duration } = usePreview();
  const mutePreview = useSettings((s) => s.settings.mutePreview);
  const fission = useRecipe((s) => s.recipe.fission);
  const { setWindow, rerender } = usePreview.getState();
  // 生成的预览（流水线或工具）；否则是直接播放源视频
  const pipeline = mode.kind !== "source";
  const audition = mode.kind === "pipeline" && mode.moduleId === "pipe.bgm";
  const name = mode.kind === "tool" ? stepName(mode.toolId) : mode.kind === "pipeline" ? moduleName(mode.moduleId) : "";
  const title = `${audition ? "背景音试听" : pipeline ? `预览 · ${name}` : "播放"}${item ? ` · ${item.name}` : ""}`;

  return (
    <DialogContent
      aria-describedby={undefined}
      className="flex max-h-[calc(100vh-3rem)] flex-col overflow-hidden sm:max-w-4xl"
    >
      <DialogHeader>
        <DialogTitle className="truncate">{title}</DialogTitle>
      </DialogHeader>
      <div className={`grid ${audition ? "min-h-28" : "min-h-[320px]"} place-items-center overflow-hidden rounded-lg bg-media`}>
        {status === "ready" && url && (audition ? (
          <AuditionPlayer key={url} url={url} initiallyMuted={mutePreview} />
        ) : result?.originalSample && mode.kind === "tool" ? (
          <AudioComparison key={url} original={mediaUrl(result.originalSample)} processed={url} muted={mutePreview} />
        ) : (
          <video key={url} src={url} controls autoPlay loop={pipeline} muted={mutePreview} className="max-h-[65vh] w-full" />
        ))}
        {status === "rendering" && (
          <div className="w-64 text-center text-sm text-media-foreground/80">
            <Spinner className="mx-auto mb-3 size-7" aria-label="加载中" />
            {pipeline ? "正在生成预览…" : "正在打开…"}
            {pipeline && percent > 0 && <Progress value={percent} className="mt-3" />}
          </div>
        )}
        {status === "error" && (
          <div className="max-w-md px-6 text-center text-sm text-media-foreground/80 select-text">
            <TriangleAlert className="mx-auto mb-3 size-7" />
            {error}
          </div>
        )}
      </div>
      {pipeline && result && status === "ready" && (
        <div className="max-h-[24vh] space-y-1 overflow-auto text-xs text-muted-foreground select-text">
          <p>
            {!audition && `${result.width}×${result.height} · `}{formatDuration(result.duration)} · 参与预览的步骤：
            {result.modules.length > 0 ? result.modules.map(stepName).join("、") : "无（仅缩小画面）"}
          </p>
          {mode.kind === "pipeline" && mode.moduleId === null && (
            <>
              <PreviewExclusions />
              {fission > 1 && <p>裂变时可点“换一组随机值”查看另一种效果。</p>}
            </>
          )}
          {result.details?.map((detail, i) => <p key={i} className="break-all">{detail}</p>)}
          {result.warnings.map((w) => (
            <p key={w} className="text-warning">
              {w}
            </p>
          ))}
          {mode.kind === "tool" && <p>工具预览处理的是这一小段（低清）：按时间点填写的参数以片段的时间为准。</p>}
        </div>
      )}
      {mode.kind === "pipeline" && mode.moduleId === "pipe.speed" && <label className="flex items-center gap-2 text-xs">
        <Checkbox aria-label="试听时随速度变调" checked={usePreview.getState().samplePitch ?? !!(useRecipe.getState().recipe.modules["pipe.speed"] as SpeedParams)?.changePitch}
          onCheckedChange={(checked) => usePreview.getState().auditionPitch(checked)} />试听时随速度变调
      </label>}
      {pipeline && !audition && (
        <DialogFooter className="sm:justify-start">
          <PreviewControls
            start={start}
            duration={duration}
            busy={status === "rendering"}
            onApply={setWindow}
            onRerender={rerender}
          />
        </DialogFooter>
      )}
    </DialogContent>
  );
}

function AudioComparison({ original, processed, muted }: { original: string; processed: string; muted: boolean }) {
  const [side, setSide] = useState<"a" | "b">("b");
  return <div className="flex flex-col items-center gap-3 p-3">
    <ChoiceGroup label="第一条音轨对比" value={side} onChange={setSide}
      options={[{ value: "a", label: "A 原声" }, { value: "b", label: "B 处理后" }]} />
    <AuditionPlayer key={side} url={side === "a" ? original : processed} initiallyMuted={muted} label={side === "a" ? "第一条音轨原声" : "第一条音轨处理后"} />
  </div>;
}

function AuditionPlayer({ url, initiallyMuted, label = "背景音混音试听" }: { url: string; initiallyMuted: boolean; label?: string }) {
  const [muted, setMuted] = useState(initiallyMuted);
  return (
    <div className="flex w-full flex-col items-center gap-2 p-3">
      <audio src={url} aria-label={label} controls autoPlay loop muted={muted}
        onVolumeChange={(e) => setMuted(e.currentTarget.muted)} />
      {muted && (
        <Button variant="secondary" size="sm" onClick={() => setMuted(false)}>仅本次取消静音</Button>
      )}
    </div>
  );
}

function PreviewControls({
  start,
  duration,
  busy,
  onApply,
  onRerender,
}: {
  start: number;
  duration: number;
  busy: boolean;
  onApply: (start: number, duration: number) => void;
  onRerender: () => void;
}) {
  const [from, setFrom] = useState(start);
  const [length, setLength] = useState(duration);
  useEffect(() => setFrom(start), [start]);
  useEffect(() => setLength(duration), [duration]);

  return (
    <div className="flex w-full flex-wrap items-center gap-2 text-xs text-muted-foreground">
      从
      <NumberInput value={from} onChange={setFrom} min={0} step="any" className="w-20" label="起点（秒）" />
      秒起，时长
      <NumberInput value={length} onChange={setLength} min={0.5} max={60} step="any" className="w-16" label="时长（秒）" />
      秒
      <Button variant="outline" size="sm" onClick={() => onApply(from, length)} disabled={busy}>
        应用
      </Button>
      <Hint label="用新的随机种子重新生成" disabledTrigger>
        <Button variant="outline" size="sm" onClick={onRerender} disabled={busy}>
          <RefreshCw /> 换一组随机值
        </Button>
      </Hint>
    </div>
  );
}
