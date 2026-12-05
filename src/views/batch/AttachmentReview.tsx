import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useQueue, type AttachmentChange } from "@/state/queue";

function Review({ changes }: { changes: AttachmentChange[] }) {
  const [selected, setSelected] = useState(() => new Set(changes.filter((c) => !c.before)));
  const finish = useQueue((s) => s.finishReload);
  return (
    <Dialog open onOpenChange={(open) => !open && finish([])}>
      <DialogContent aria-describedby="attachment-review-note">
        <DialogHeader><DialogTitle>重载字幕与封面</DialogTitle></DialogHeader>
        <p id="attachment-review-note" className="text-sm">
          {changes.length ? "勾选要应用的变更。已有的关联默认保留。" : "同名文件与当前关联一致。"}
        </p>
        <div className="max-h-[50vh] space-y-2 overflow-auto">
          {changes.map((c) => (
            <label key={c.id + c.kind} className="flex items-start gap-2 text-xs">
              <Checkbox aria-label={`${c.path} · ${c.kind === "cover" ? "封面" : "字幕"}`} checked={selected.has(c)} onCheckedChange={(checked) => {
                const next = new Set(selected);
                if (checked) next.add(c); else next.delete(c);
                setSelected(next);
              }} />
              <span className="break-all">{c.path} · {c.kind === "cover" ? "封面" : "字幕"}<br />
                当前：{c.before ?? "无"}<br />重载后：{c.after ?? "清除关联"}
              </span>
            </label>
          ))}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => finish([])}>关闭</Button>
          {!!changes.length && <Button disabled={!selected.size} onClick={() => finish([...selected])}>应用 {selected.size} 项变更</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function AttachmentReview() {
  const changes = useQueue((s) => s.attachmentChanges);
  return changes && <Review changes={changes} />;
}
