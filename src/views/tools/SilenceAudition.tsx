import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { isTauri, mediaUrl, releasePreviewFile } from "@/lib/backend";
import { analyzeSilence, cancelSilencePreview, renderSilenceSample, type SilenceReport } from "@/lib/tools";
import { useSelectedVideo } from "@/state/selection";
import { useSettings } from "@/state/settings";
import type { RemoveSilenceParams } from "@/features/tools/remove-silence";

let nextRequest = 0;
const seconds = (value: number) => Number(value.toFixed(2));

export default function SilenceAudition({ params }: { params: RemoveSilenceParams }) {
  const video = useSelectedVideo()?.item;
  const [lastAnalysis, setLastAnalysis] = useState("");
  const key = JSON.stringify([video?.id, video?.path, params]);
  if (!video) return <p className="text-xs text-muted-foreground">在批量队列中添加或选择在线视频后可分析切点。</p>;
  if (video.info?.audio.length === 0) return <p role="status">视频没有音轨，无法检测静音。</p>;
  return <Analysis key={key} path={video.path} name={video.name} params={params}
    stale={!!lastAnalysis && lastAnalysis !== key} onAnalyze={() => setLastAnalysis(key)} />;
}

function Analysis({ path, name, params, stale, onAnalyze }: {
  path: string; name: string; params: RemoveSilenceParams; stale: boolean; onAnalyze: () => void;
}) {
  const [report, setReport] = useState<SilenceReport | null>(null);
  const [index, setIndex] = useState(0);
  const [busy, setBusy] = useState("");
  const [message, setMessage] = useState("");
  const [player, setPlayer] = useState<{ file: string; label: string } | null>(null);
  const request = useRef<number | null>(null);
  const mute = useSettings((s) => s.settings.mutePreview);
  useEffect(() => () => {
    if (request.current !== null) void cancelSilencePreview(request.current).catch(() => {});
    request.current = null;
  }, []);
  useEffect(() => () => { if (player) releasePreviewFile(player.file); }, [player]);

  async function generate(kind: "分析" | "原片" | "处理后") {
    const id = ++nextRequest;
    request.current = id;
    setBusy(kind === "分析" ? "正在分析第一条音轨…" : "正在生成试听…");
    setMessage("");
    setPlayer(null);
    try {
      if (kind === "分析") {
        onAnalyze();
        setReport(null);
        setIndex(0);
        const result = await analyzeSilence(id, path, params);
        if (request.current === id) setReport(result);
      } else if (report) {
        const { start, end } = report.intervals[index];
        const from = Math.max(start - 1.5, report.intervals[index - 1]?.end ?? 0);
        const to = Math.min(end + 1.5, report.intervals[index + 1]?.start ?? report.duration);
        const speed = kind === "原片" ? 1 : params.mode === "speed" ? params.speed : 0;
        const file = await renderSilenceSample(id, path, { from, start, end, to, speed });
        if (request.current === id) setPlayer({ file, label: `${kind} · 第 ${index + 1} 段` });
        else releasePreviewFile(file);
      }
    } catch (e) {
      if (request.current === id) setMessage(String(e));
    } finally {
      if (request.current === id) {
        request.current = null;
        setBusy("");
      }
    }
  }

  function cancel() {
    const id = request.current;
    if (id !== null) void cancelSilencePreview(id).catch(() => {});
    request.current = null;
    setBusy("");
    setMessage("已取消");
  }

  return (
    <section aria-label="静音切点试听" className="space-y-2 border-t pt-3 text-xs">
      <p className="break-all">当前视频：{name}</p>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" size="sm" disabled={!isTauri || !!busy} onClick={() => void generate("分析")}>分析当前视频</Button>
        {busy && <Button variant="outline" size="sm" onClick={cancel}>取消</Button>}
      </div>
      {(busy || message || stale) && <p role="status">{busy || message || "视频或参数已更改，请重新分析。"}</p>}
      {report && (report.intervals.length ? <>
        <p role="status">共 {report.intervals.length} 段，预计节省 {seconds(report.duration - report.outputDuration)} 秒</p>
        <div className="max-h-40 space-y-1 overflow-y-auto">
          {report.intervals.map(({ start, end }, i) => (
            <Button key={start} size="sm" variant={index === i ? "secondary" : "ghost"} aria-pressed={index === i}
              disabled={!!busy} className="w-full justify-start" onClick={() => { setIndex(i); setPlayer(null); setMessage(""); }}>
              第 {i + 1} 段 · {seconds(start)}–{seconds(end)} 秒
            </Button>
          ))}
        </div>
        <div className="flex flex-wrap gap-2">
          {(["原片", "处理后"] as const).map((kind) => <Button key={kind} size="sm" variant="outline" disabled={!!busy}
            onClick={() => void generate(kind)}>试听{kind}</Button>)}
        </div>
        {player && <div><p>{player.label}</p><audio className="w-full" key={player.file} src={mediaUrl(player.file)}
          aria-label={player.label} controls autoPlay muted={mute} /></div>}
      </> : <p role="status">没有需要处理的静音。</p>)}
    </section>
  );
}
