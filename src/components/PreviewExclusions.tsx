import { Button } from "@/components/ui/button";
import { PREVIEW_EXCLUDED } from "@/features/pipeline";
import { stepName, usePreview } from "@/state/preview";
import { useRecipe } from "@/state/recipe";

/** 画面预览跳过的已启用步骤，随配方开关更新。 */
export default function PreviewExclusions({ disabled = false }: { disabled?: boolean }) {
  const modules = useRecipe((s) => s.recipe.modules);
  const skipped = PREVIEW_EXCLUDED.filter((id) => modules[id]?.enabled);
  if (!skipped.length) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-2">
      <span>{skipped.map(stepName).join("、")}未参与画面预览</span>
      {skipped.filter((id) => id === "pipe.speed" || id === "pipe.intro-outro").map((id) => (
        <Button key={id} variant="link" size="sm" disabled={disabled} onClick={() => usePreview.getState().previewPipeline(id)}>预览{stepName(id)}</Button>
      ))}
      {skipped.includes("pipe.bgm") && (
        <Button variant="link" size="sm" disabled={disabled} onClick={() => usePreview.getState().previewPipeline("pipe.bgm")}>
          试听背景音
        </Button>
      )}
    </div>
  );
}
