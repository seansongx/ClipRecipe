// 工具箱：分类 → 工具列表 → 工作区三栏。
// 左栏分类（竖向 Tabs）、中栏搜索 + 当前分类的工具（竖向 Tabs，选中项用组件自带的选中态）、右栏是选中工具的工作区。
// 选中的工具在 state/tools.ts 的 openId：批量处理页的工具菜单经 useTools.open 跳到这里并选中；没有选中时选第一个。

import { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "@/components/ui/input-group";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsTrigger } from "@/components/ui/tabs";
import VerticalTabsList from "@/components/VerticalTabsList";
import { TOOLS, groupBy, type Feature } from "@/features/registry";
import { useTools } from "@/state/tools";
import ToolWorkspace, { STATUS_LABEL, TOOL_PANEL_ID, toolTabId } from "./tools/ToolWorkspace";

const ALL = "all";
const CATEGORIES = groupBy(TOOLS);

/** 竖向 Tabs 里“一列平铺条目”的标签栏：不要 Tabs 默认的整块灰底容器。 */
const FLAT_LIST = "h-fit w-full gap-0.5 rounded-none bg-transparent p-0";

/** 分类条目：选中是 muted 底 + 前景色，未选中是次要色。 */
const CATEGORY_TAB =
  "h-8 flex-none rounded-md px-2.5 text-muted-foreground hover:bg-muted/60 data-active:bg-muted data-active:text-foreground dark:text-muted-foreground dark:data-active:border-transparent dark:data-active:bg-muted dark:data-active:text-foreground";

/** 工具条目（两行）：选中是 secondary 底 + 主色描边 + 名称加粗，未选中透明底、悬停有浅底。 */
const TOOL_TAB =
  "h-auto flex-none gap-2 rounded-lg px-2.5 text-muted-foreground group-data-vertical/tabs:py-2 not-data-active:hover:bg-muted/60 data-active:border-primary data-active:bg-secondary data-active:text-foreground dark:text-muted-foreground dark:data-active:border-primary dark:data-active:bg-secondary dark:data-active:text-foreground";

function Categories({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  return (
    <Tabs value={value} onValueChange={(v) => onChange(String(v))} orientation="vertical" className="gap-0">
      <VerticalTabsList aria-label="工具分类" className={FLAT_LIST}>
        <TabsTrigger value={ALL} className={CATEGORY_TAB}>
          全部
          <span className="ml-auto text-muted-foreground in-data-active:text-inherit">{TOOLS.length}</span>
        </TabsTrigger>
        {CATEGORIES.map(([group, tools]) => (
          <TabsTrigger key={group} value={group} className={CATEGORY_TAB}>
            {group}
            <span className="ml-auto text-muted-foreground in-data-active:text-inherit">{tools.length}</span>
          </TabsTrigger>
        ))}
      </VerticalTabsList>
    </Tabs>
  );
}

function matchingTools(query: string, category: string) {
  const q = query.trim().toLowerCase();
  if (q) return TOOLS.filter((t) => `${t.name}${t.summary}${t.id}`.toLowerCase().includes(q));
  return category === ALL ? TOOLS : TOOLS.filter((t) => t.group === category);
}

function ToolList({ tools, heading }: { tools: Feature[]; heading: string }) {
  const openId = useTools((s) => s.openId);
  const runningId = useTools((s) => (s.run?.running ? s.run.toolId : null));
  const select = useTools((s) => s.select);

  return (
    <>
      <p className="px-2.5 pt-1 pb-2 text-xs font-medium text-muted-foreground">{heading} · {tools.length} 个</p>
      {tools.length === 0 ? (
        <p role="status" className="px-2.5 py-4 text-xs text-muted-foreground">没有匹配的工具</p>
      ) : (
        <Tabs
          value={openId}
          onValueChange={(value, details) => {
            // 筛选已经选定了下一项。忽略旧标签卸载时 Tabs 发出的临时替代项。
            if (details.reason === "none" && typeof value === "string") select(value);
          }}
          orientation="vertical"
          className="gap-0"
        >
          <VerticalTabsList aria-label="工具" className={FLAT_LIST}>
            {tools.map((tool) => (
              <TabsTrigger
                key={tool.id}
                value={tool.id}
                id={toolTabId(tool.id)}
                aria-controls={tool.id === openId ? TOOL_PANEL_ID : undefined}
                aria-label={`打开 ${tool.name}`}
                className={TOOL_TAB}
              >
                <span className="flex min-w-0 flex-1 flex-col items-start">
                  <span className="max-w-full truncate text-foreground in-data-active:font-semibold">{tool.name}</span>
                  <span className="max-w-full truncate font-normal text-muted-foreground in-data-active:text-inherit">
                    {tool.summary}
                  </span>
                </span>
                {tool.status !== "done" && <Badge variant="outline">{STATUS_LABEL[tool.status]}</Badge>}
                {runningId === tool.id && <Spinner aria-label="运行中" />}
              </TabsTrigger>
            ))}
          </VerticalTabsList>
        </Tabs>
      )}
    </>
  );
}

export default function ToolboxView() {
  const openId = useTools((s) => s.openId);
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState(() => TOOLS.find((t) => t.id === openId)?.group ?? ALL);
  const searchInput = useRef<HTMLInputElement>(null);
  const tools = matchingTools(query, category);
  const runId = useTools((s) => s.run?.running ? s.run.toolId : null);
  const hiddenRun = runId && !tools.some((t) => t.id === runId) ? TOOLS.find((t) => t.id === runId) : null;

  function setFilter(nextQuery: string, nextCategory: string, preferredId = openId) {
    const matches = matchingTools(nextQuery, nextCategory);
    const nextId = matches.some((t) => t.id === preferredId) ? preferredId : matches[0]?.id ?? null;
    setQuery(nextQuery);
    setCategory(nextCategory);
    if (openId !== nextId) useTools.getState().select(nextId);
  }

  useEffect(() => {
    if (!useTools.getState().openId && TOOLS[0]) useTools.getState().select(TOOLS[0].id);
  }, []);

  return (
    <div className="flex h-full">
      <nav className="w-[200px] shrink-0 border-r bg-card px-2 py-3">
        <Categories value={category} onChange={(value) => setFilter("", value)} />
      </nav>

      <section aria-label="工具列表" className="flex w-[300px] shrink-0 flex-col border-r bg-card">
        <div className="shrink-0 px-2 pt-3 pb-2">
          <InputGroup>
            <InputGroupAddon>
              <Search />
            </InputGroupAddon>
            <InputGroupInput
              ref={searchInput}
              value={query}
              onChange={(e) => setFilter(e.target.value, e.target.value.trim() ? ALL : category)}
              placeholder="搜索工具"
              aria-label="搜索工具"
            />
            {query && (
              <InputGroupAddon align="inline-end">
                <Button variant="ghost" size="icon-sm" aria-label="清除搜索" onClick={() => {
                  setFilter("", category);
                  searchInput.current?.focus();
                }}><X /></Button>
              </InputGroupAddon>
            )}
          </InputGroup>
        </div>
        <ScrollArea className="min-h-0 flex-1">
          <div className="px-2 pb-3">
            <ToolList tools={tools} heading={query.trim() ? "搜索结果" : category === ALL ? "全部工具" : category} />
            {hiddenRun && (
              <Button variant="link" size="sm" onClick={() => setFilter("", hiddenRun.group, hiddenRun.id)}>
                查看运行中的{hiddenRun.name}
              </Button>
            )}
          </div>
        </ScrollArea>
      </section>

      <div className="min-w-0 flex-1 bg-background">{openId && <ToolWorkspace id={openId} />}</div>
    </div>
  );
}
