import { useState } from "react";
import { FolderSearch } from "lucide-react";
import { Button } from "@/components/ui/button";
import { isTauri, revealOutput } from "@/lib/backend";

/** 使用后端回报的最终路径，支持文件及目录型产物。 */
export default function OutputFiles({ paths }: { paths: string[] }) {
  const [error, setError] = useState("");
  const locate = async (path: string) => {
    setError("");
    try {
      await revealOutput(path);
    } catch (e) {
      setError(String(e));
    }
  };
  const list = <ul className="space-y-1">
    {paths.map((path) => <li key={path} className="flex items-center gap-2">
      <span className="min-w-0 flex-1 break-all select-text">{path}</span>
      <Button size="icon-sm" variant="ghost" disabled={!isTauri} title="在文件管理器中定位"
        aria-label={`定位 ${path}`} onClick={() => void locate(path)}><FolderSearch /></Button>
    </li>)}
  </ul>;
  return <div className="mt-1 text-xs text-muted-foreground">
    {paths.length > 1 ? <details><summary className="cursor-pointer">输出文件（{paths.length}）</summary>{list}</details> : list}
    {error && <p role="alert" className="break-all text-destructive">{error}</p>}
  </div>;
}
