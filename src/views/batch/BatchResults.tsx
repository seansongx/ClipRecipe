import { useState } from "react";
import OutputFiles from "@/components/OutputFiles";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { formatSize } from "@/lib/format";
import { isTauri } from "@/lib/backend";
import { useQueue } from "@/state/queue";
import { useRecipe } from "@/state/recipe";

const groups = [
  ["done", "成功"], ["failed", "失败"], ["cancelled", "取消"], ["skipped", "跳过"],
] as const;

export default function BatchResults() {
  const [open, setOpen] = useState(false);
  const results = useQueue((s) => s.results);
  const running = useQueue((s) => s.running);
  const items = useQueue((s) => s.items);
  const importing = useQueue((s) => !!s.importing);
  if (running || results.length === 0) return null;
  const sections = groups.map(([state, label]) => ({ state, label, rows: results.filter((r) => r.state === state) }));
  const queueIds = new Set(items.map((i) => i.id));
  const retryCount = results.filter((r) => r.state === "failed" && queueIds.has(r.id)).length;
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger render={<Button size="sm" variant="outline" className="mx-3 mb-2" />}>查看批次结果</DialogTrigger>
    <DialogContent className="sm:max-w-xl">
      <DialogHeader>
        <DialogTitle>批次结果</DialogTitle>
        <DialogDescription>{sections.map(({ label, rows }) => `${label} ${rows.length}`).join(" · ")}</DialogDescription>
      </DialogHeader>
      <div className="max-h-[55vh] space-y-4 overflow-auto pr-1">
        {sections.map(({ state, label, rows }) => {
          if (!rows.length) return null;
          return <section key={state}>
            <h3 className="mb-1 text-sm font-medium">{label}（{rows.length}）</h3>
            <ul className="divide-y">{rows.map((row) => <li key={row.id} className="py-1.5 text-xs">
              <p className="break-all select-text">{row.path}</p>
              {row.reason && <p className="break-all text-muted-foreground select-text">{row.reason}</p>}
              {row.stats?.map((stat, i) => <p key={i} className="text-muted-foreground">
                第 {stat.round} 轮 · {stat.encoder}{stat.softwareFallback && "（硬件失败后回退）"}
                {stat.outputBytes !== null && ` · ${formatSize(stat.inputBytes)} → ${formatSize(stat.outputBytes)}`}
                {stat.outputBytes !== null && stat.inputBytes > 0 && ` · 输出为源文件的 ${(stat.outputBytes * 100 / stat.inputBytes).toFixed(1)}%`}
              </p>)}
              {row.outputs.length > 0 && <OutputFiles paths={row.outputs} />}
            </li>)}</ul>
          </section>;
        })}
      </div>
      {retryCount > 0 && <Button disabled={!isTauri || importing} onClick={() => {
        setOpen(false);
        void useQueue.getState().start(useRecipe.getState().recipe, "failed");
      }}>按当前配方重试失败项（{retryCount}）</Button>}
    </DialogContent>
  </Dialog>;
}
