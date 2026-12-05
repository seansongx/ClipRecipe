import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import path from "node:path";

export async function checkEditingPreviews(page, ui, dir, media) {
  await ui.nav(page, "batch", "视频队列");
  await ui.clearQueue(page);
  await ui.dropOnQueue(page, [media.a, media.b]);
  await ui.waitRows(page, "导入合并源视频", (rows) => rows.length === 2);
  const [settings, recipe, videos] = await page.evaluate(async () => {
    const { useSettings } = await import("/src/state/settings.ts");
    const { useRecipe } = await import("/src/state/recipe.ts");
    const { useQueue, planBatch } = await import("/src/state/queue.ts");
    return [useSettings.getState().settings, useRecipe.getState().recipe, planBatch(useQueue.getState().items, false).tasks];
  });
  const cmd = async (name, args) => {
    const reply = await page.invoke(name, args);
    assert.ok(reply.ok, name + ": " + reply.error);
    return reply.value;
  };
  const request = { tool: "tool.merge", settings, videos, params: { shuffle: true }, seed: 23, folders: {}, outputDir: dir };
  const merged = await cmd("preview_tool_plan", { request });
  assert.equal(merged.length, 1);
  assert.equal(merged[0].inputs.length, 2);
  assert.deepEqual(merged, await cmd("preview_tool_plan", { request }));
  const root = path.join(dir, "plan-folders");
  fs.mkdirSync(path.join(root, "empty"), { recursive: true });
  fs.copyFileSync(media.a, path.join(root, "1.mp4"));
  const grouped = await cmd("preview_tool_plan", { request: { ...request, tool: "tool.folder-merge", folders: { source: root }, params: { grouping: "subfolder" } } });
  assert.ok(grouped.some((r) => r.label === "empty" && !r.inputs.length));
  assert.ok(grouped.some((r) => r.inputs.length === 1 && r.notes.join("").includes("预计输出")));
  const tracks = await cmd("preview_tool_plan", { request: { ...request, tool: "tool.remux", params: {} } });
  assert.ok(tracks.every((r) => r.notes.some((n) => n.includes("音轨"))));
  const subtitles = await cmd("preview_tool_plan", { request: { ...request, tool: "tool.subtitle-extract", params: {} } });
  assert.ok(subtitles.every((r) => r.notes.join("").includes("跳过")));
  assert.match((await cmd("invalid_name_patterns", { text: "ok\n\n[" }))[0], /第 3 行/);
  for (const tool of ["tool.split", "tool.remove-still", "tool.smart-trim"]) {
    const report = await cmd("analyze_video_cuts", { request: 33, path: media.a, tool, params: tool === "tool.split" ? { mode: "count", count: 2 } : {} });
    assert.ok(report.duration > 0 && report.outputDuration <= report.duration + .01);
    if (tool === "tool.split") assert.equal(report.intervals.length, 2);
  }
  // 切到工具箱，暂停舞台的自动取帧，避免它取消下面的原生片段预览。
  await page.evaluate(async () => (await import("/src/state/tools.ts")).useTools.getState().open("tool.merge", "all"));
  await page.click({ selector: "button", text: "查看处理计划" });
  await page.waitFor("工作区显示合并输出", () => document.querySelector("[data-tool-workspace]")?.innerText.includes("预计输出"));
  try {
    for (const moduleId of ["pipe.speed", "pipe.intro-outro"]) {
      const params = moduleId === "pipe.speed" ? { mode: "segmented", segmentCount: { min: 2, max: 2 }, changePitch: true }
        : { introEnabled: true, intro: { mode: "file", path: media.b }, outroEnabled: true, outro: { mode: "file", path: media.b } };
      const current = { ...recipe, modules: { ...recipe.modules, [moduleId]: { ...recipe.modules[moduleId], ...params, enabled: true } } };
      const preview = await cmd("render_preview", { spec: { path: media.a, recipe: current, settings, onlyModule: moduleId,
        number: 1, seed: 7, output: { kind: "clip", start: 0, duration: 1 } } });
      try {
        const info = await cmd("probe_media", { path: preview.path });
        assert.ok(info.video && info.audio.length && info.duration > .5);
        assert.ok(preview.details.length >= 2);
      } finally { await cmd("release_preview_file", { path: preview.path }); }
    }
    await ui.openTool(page, "音量音调");
    await page.click({ selector: "[data-tool-workspace] button", text: "预览" });
    const audio = (label) => page.waitFor(label, (label) => {
      const player = document.querySelector(`audio[aria-label="${label}"]`);
      return player?.readyState >= 2 && Number.isFinite(player.duration) ? player.duration : 0;
    }, [label]);
    const processed = await audio("第一条音轨处理后");
    await page.click({ selector: "[role=dialog] button", text: "A 原声" });
    assert.ok(Math.abs(await audio("第一条音轨原声") - processed) < 0.1);
    await page.evaluate(async () => (await import("/src/state/preview.ts")).usePreview.getState().close());
    await ui.openTool(page, "视频倒放");
    await page.waitFor("显示样片画面缓存", () => document.querySelector("[data-tool-workspace] [role=status]")?.textContent.includes("画面缓存约"));
  } finally {
    await ui.nav(page, "batch", "视频队列");
  }
}

export async function checkScaledQueue(page, ui, media) {
  await ui.nav(page, "batch", "视频队列");
  await ui.clearQueue(page);
  await ui.dropOnQueue(page, [media.a]);
  await ui.waitRows(page, "载入缩放测试素材", (rows) => rows.length === 1);
  const cdp = page.cdp;
  const scale = Number(process.env.CLIPRECIPE_TEST_SCALE);
  const metrics = await page.evaluate(() => ({ dpr: devicePixelRatio, width: innerWidth, height: innerHeight }));
  if (scale) assert.ok(Math.abs(metrics.dpr - scale) < .01, JSON.stringify(metrics));
  const geometry = await page.evaluate(() => {
    const button = Array.from(document.querySelectorAll("button")).find((b) => b.textContent.trim() === "开始处理");
    const rect = button?.getBoundingClientRect();
    return rect && rect.bottom <= innerHeight && rect.right <= innerWidth && rect.width > 0 && document.documentElement.scrollWidth <= innerWidth;
  });
  assert.ok(geometry, "开始按钮应完整显示，页面不横向溢出：" + JSON.stringify(metrics));
  const { nodes } = await cdp.send("Accessibility.getFullAXTree");
  assert.ok(nodes.some((n) => n.role.value === "button" && n.name?.value === "开始处理"));
  assert.ok(nodes.some((n) => n.role.value === "listbox" && n.name?.value));
  await page.evaluate(() => document.querySelector('[role="listbox"]').focus());
  await cdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
  await cdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowDown", code: "ArrowDown", windowsVirtualKeyCode: 40 });
  assert.ok(await page.evaluate(() => !!document.getElementById(document.activeElement?.getAttribute("aria-activedescendant"))));
  return JSON.stringify(metrics);
}

export async function checkNativeTray(session) {
  const page = session.page;
  const loaded = await page.invoke("load_settings");
  assert.ok(loaded.ok);
  try {
    assert.ok((await page.invoke("save_settings", { settings: { ...loaded.value, tray: true } })).ok);
    const script = fileURLToPath(new URL("./e2e-tray.ps1", import.meta.url));
    const result = execFileSync("pwsh", ["-NoProfile", "-NonInteractive", "-File", script,
      "-AppPid", String(session.appPid())], { timeout: 30000, encoding: "utf8", windowsHide: true });
    return result.trim();
  } finally { await page.invoke("save_settings", { settings: loaded.value }); }
}
