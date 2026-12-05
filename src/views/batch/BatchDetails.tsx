import { useEffect, useState } from "react";
import { isTauri, previewBatchOutputs, type BatchOutputs } from "@/lib/backend";
import { batchTime } from "@/lib/nameTemplate";
import { type planBatch, useQueue } from "@/state/queue";
import { useRecipe } from "@/state/recipe";
import { useSettings } from "@/state/settings";

export default function BatchDetails({ plan }: { plan: ReturnType<typeof planBatch> }) {
  const startedAt = useQueue((s) => s.previewTime);
  const settings = useSettings((s) => s.settings);
  const recipe = useRecipe((s) => s.recipe);
  const [outputs, setOutputs] = useState<BatchOutputs | null>(null);
  const [error, setError] = useState("");
  useEffect(() => () => { useQueue.setState({ previewTime: null }); }, []);
  useEffect(() => {
    setOutputs(null);
    setError("");
    if (!startedAt || !plan.tasks.length || !isTauri) return;
    let active = true;
    const timer = setTimeout(() => {
      previewBatchOutputs({ tasks: plan.tasks, settings, recipe, outputDir: settings.outputDir, startedAt })
        .then((result) => { if (active) setOutputs(result); })
        .catch((e) => { if (active) setError(String(e)); });
    }, 120);
    return () => { active = false; clearTimeout(timer); };
  }, [plan, settings, recipe, startedAt]);

  return (
    <details onToggle={(e) => useQueue.setState({ previewTime: e.currentTarget.open ? batchTime() : null })}>
      <summary className="cursor-pointer">任务与输出明细</summary>
      {startedAt && <div className="mt-2 max-h-[28vh] space-y-2 overflow-auto break-all pr-1 text-xs select-text">
        <p>重名时{settings.onExists === "overwrite" ? "覆盖已有文件" : "自动改名"}。
          {settings.moveBack && "成功后移回源目录。"}
          {settings.deleteSource ? (settings.deleteToTrash ? "成功后将源视频移入回收站。" : "成功后永久删除源视频。") : "保留源视频。"}
        </p>
        {plan.tasks.length > 0 && <p className="text-muted-foreground">按当前目录预计，开始时会重新检查路径。</p>}
        {error && <p role="alert" className="text-destructive">无法预估路径：{error}</p>}
        {!outputs && !error && plan.tasks.length > 0 && <p role="status">{isTauri ? "正在检查输出路径…" : "在桌面应用中可查看输出路径"}</p>}
        {plan.tasks.map((task) => {
          const entry = outputs?.[task.id];
          return <div key={task.id} className="border-t pt-1">
            <p>待处理：{task.path}</p>
            {entry && ("Err" in entry ? <p className="text-destructive">{entry.Err}</p> : entry.Ok.map((out) => (
              <div key={out.write.path} className="mt-1 pl-2 text-muted-foreground">
                {settings.targetFormat === "source" && task.path.split(".").pop()?.toLowerCase() !== out.write.path.split(".").pop()?.toLowerCase() && <p>源扩展名无法沿用，预计改用 {out.write.path.split(".").pop()?.toUpperCase()}。</p>}
                <p>写入：{out.write.path} {out.write.overwrite ? "（覆盖）" : out.write.renamed ? "（自动改名）" : ""}</p>
                {out.destination !== out.write.path && <p>移回：{out.destination} {out.moveOverwrite ? "（替换）" : out.moveRenamed ? "（自动改名）" : ""}</p>}
              </div>
            )))}
          </div>;
        })}
        {plan.skipped.map((item) => <p key={item.id} className="border-t pt-1 text-muted-foreground">跳过：{item.path}（{item.reason}）</p>)}
      </div>}
    </details>
  );
}
