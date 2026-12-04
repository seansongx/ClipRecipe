import assert from "node:assert/strict";
import path from "node:path";

export async function checkToolboxFilters(page, ui, dir, media) {
  const search = (value) => page.fill({ selector: "input", label: "搜索工具" }, value);
  const category = (name) => page.click({ selector: "[aria-label=工具分类] [role=tab]", textStarts: name });
  const selected = (name, id) => page.waitFor("列表选中项、工作区和启动目标一致", async (name, id) => {
    const tab = document.querySelector("[aria-label=工具] [aria-selected=true]");
    const panel = document.querySelector("[data-tool-workspace]");
    const { useTools } = await import("/src/state/tools.ts");
    return tab?.getAttribute("aria-label") === "打开 " + name && panel?.getAttribute("aria-labelledby") === tab.id &&
      panel.dataset.toolWorkspace === id && useTools.getState().openId === id;
  }, [name, id]);
  const empty = () => page.waitFor("无匹配时清空工作区和启动目标", async () => {
    const { useTools } = await import("/src/state/tools.ts");
    return document.querySelector("[aria-label=工具列表]")?.innerText.includes("没有匹配的工具") &&
      !document.querySelector("[data-tool-workspace]") && useTools.getState().openId === null;
  });

  await ui.nav(page, "toolbox", "工具箱");
  await ui.openTool(page, "视频分割");
  await category("合并与分割");
  await selected("视频分割", "tool.split");
  await category("音频与转换");
  await selected("音视频提取", "tool.extract-av");
  await search("TOOL.AV-MUX");
  await selected("音视频合成", "tool.av-mux");
  const folder = { selector: "[data-tool-workspace] input", label: "音频文件夹" };
  await page.fill(folder, dir);
  await search("not-a-tool-123");
  await empty();
  const launches = () => page.evaluate(() => window.__e2e.ipc.filter((r) => r.cmd === "start_tool").length);
  const before = await launches();
  await page.evaluate(async () => (await import("/src/state/tools.ts")).useTools.getState().start());
  assert.equal(await launches(), before);
  await page.click({ selector: "button", label: "清除搜索" });
  await selected("视频合并", "tool.merge");
  await search("音视频合成");
  await selected("音视频合成", "tool.av-mux");
  await page.waitFor("筛选不丢失已填写的工具参数", (dir) => document.querySelector("input[aria-label=音频文件夹]")?.value === dir, [dir]);
  await category("画面效果");
  await selected("定帧动画", "tool.freeze-anim");
  assert.equal(await page.evaluate(() => document.querySelector("input[aria-label=搜索工具]").value), "");

  await ui.nav(page, "batch", "视频队列");
  await ui.clearQueue(page);
  await ui.dropOnQueue(page, [media.long]);
  await ui.waitRows(page, "导入工具测试视频", (rows) => rows.length === 1);
  await page.click({ selector: "li[data-row-index] p[data-path]" });
  await ui.menu(page, { selector: "main section:has(> header > h1) button", text: "工具" }, "进度条");
  await selected("进度条", "tool.progress-bar");
  await ui.setOutputDir(page, path.join(dir, "filter-output"), "[data-tool-workspace]");
  await page.click({ selector: "[data-tool-workspace] button", text: "开始" });
  await page.waitFor("进度条工具已经收到后端任务", () => !!document.querySelector("[data-tool-workspace] ul li"));
  await search("not-a-tool-123");
  await empty();
  await page.click({ selector: "button", text: "查看运行中的进度条" });
  await selected("进度条", "tool.progress-bar");
  await page.click({ selector: "[data-tool-workspace] button", text: "停止" });
  await page.waitFor("找回同一任务后成功停止", () => document.querySelector("[data-tool-workspace] footer")?.textContent.includes("取消 1"));
  await ui.nav(page, "batch", "视频队列");
}
