import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

export async function checkRecipeImport(page, ui, dir) {
  const file = path.join(dir, "ordinary.json");
  await ui.nav(page, "batch", "视频队列");
  const snapshot = () => page.evaluate(async () => {
    const current = (await import("/src/state/recipe.ts")).useRecipe.getState();
    return [JSON.stringify(current.recipe), localStorage.getItem("cliprecipe.recipe"), current.revision];
  });
  await page.evaluate(async () => (await import("/src/state/recipe.ts")).useRecipe.getState().setEnabled("pipe.crop", true));
  for (const [entry, data, reason] of [
    ["dialog", { title: "示例" }, "未找到可识别"],
    ["drop", { title: "示例" }, "未找到可识别"],
    ["drop", { version: 99 }, "请升级"],
  ]) {
    fs.writeFileSync(file, JSON.stringify(data));
    await page.evaluate(async () => (await import("/src/state/recipe.ts")).useRecipe.setState({ importError: null }));
    const before = await snapshot();
    if (entry === "dialog") {
      await page.queueDialog(file);
      await page.click({ selector: "aside header button", label: "导入配方" });
    } else await ui.dropOnQueue(page, [file]);
    await page.waitFor("配方栏显示拒绝原因", (s) => document.querySelector("aside [role=alert]")?.textContent.includes(s), [reason]);
    assert.deepEqual(await snapshot(), before);
  }
  fs.writeFileSync(file, JSON.stringify({ modules: { "pipe.bitrate": { enabled: true } } }));
  await ui.dropOnQueue(page, [file]);
  await page.waitFor("兼容旧配方并清除导入错误", () => !document.querySelector("aside [role=alert]") && JSON.parse(localStorage.getItem("cliprecipe.recipe")).modules["pipe.bitrate"].enabled);
  await page.evaluate(async () => (await import("/src/state/recipe.ts")).useRecipe.getState().reset());
}

export async function checkBatchCounts(page, ui, dir, media) {
  await ui.nav(page, "batch", "视频队列");
  await ui.clearQueue(page);
  await ui.dropOnQueue(page, [media.a, media.b, media.portrait]);
  await ui.waitRows(page, "三项测试输入", (rows) => rows.length === 3);
  await page.evaluate(async () => {
    const { useQueue } = await import("/src/state/queue.ts");
    const { useSettings } = await import("/src/state/settings.ts");
    useSettings.getState().update({ skipDone: true, openOutput: false });
    useQueue.setState(({ items }) => ({
      items: items.map((item, i) => i === 0 ? { ...item, state: "done" } : i === 1 ? { ...item, probeError: "无法读取", info: null } : item),
    }));
  });
  const check = (expected) => page.waitFor(expected, (s) => document.querySelector("aside footer").textContent.includes(s), [expected]);
  const fission = (v) => page.fill({ selector: "aside footer input", label: "裂变次数" }, v);
  await fission(2);
  await check("处理 1 个，预计输出 2 个 · 跳过已完成 1 个 · 无法读取 1 个");
  const skip = (skipDone) => page.evaluate(async (v) => (await import("/src/state/settings.ts")).useSettings.getState().update({ skipDone: v }), skipDone);
  await skip(false);
  await check("处理 2 个，预计输出 4 个");
  await fission(3);
  await check("处理 2 个，预计输出 6 个");
  await skip(true);
  await fission(2);
  await ui.setOutputDir(page, path.join(dir, "batch-out"));
  assert.equal(await page.evaluate(() => document.querySelector("aside footer details").open), false);
  await page.click({ selector: "aside footer summary", text: "任务与输出明细" });
  const planned = await page.waitFor("显示两条写入路径与两项跳过原因", () => {
    const details = document.querySelector("aside footer details");
    if (!details?.innerText.includes("（已完成）") || !details.innerText.includes("（无法读取：")) return null;
    const paths = [...details.querySelectorAll("p")].filter((p) => p.textContent.startsWith("写入："))
      .map((p) => p.textContent.slice("写入：".length).trim());
    return paths.length === 2 ? paths : null;
  });
  await ui.startBatch(page);
  await ui.waitBatchFinished(page);
  await check("处理 0 个，预计输出 0 个");
  assert.equal(await page.evaluate(() => [...document.querySelectorAll("aside footer button")].find((b) => b.textContent.includes("开始处理")).disabled), true);
  const files = fs.readdirSync(path.join(dir, "batch-out"), { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
  assert.equal(files.length, 2);
  assert.ok(planned.every((p) => fs.statSync(p).size > 0));
  await ui.clearQueue(page);
  await fission(1);
}

export async function checkMuxInputs(page, ui, dir, ffmpeg) {
  const video = path.join(dir, "video");
  const audio = path.join(dir, "audio");
  fs.mkdirSync(video);
  fs.mkdirSync(audio);
  const generate = (args) => execFileSync(ffmpeg, ["-hide_banner", "-loglevel", "error", "-f", "lavfi", ...args], { windowsHide: true });
  generate(["-i", "color=s=64x64:r=10", "-t", "10", path.join(video, "clip.mp4")]);
  generate(["-i", "sine", "-t", "20", path.join(audio, "clip.wav")]);
  await ui.openTool(page, "音视频合成");
  const run = () => page.click({ selector: "[data-tool-workspace] footer button", text: "开始" });
  const alert = (text) => page.waitFor(text, (s) => document.querySelector("#tool-start-error")?.textContent.includes(s), [text]);
  const folder = (label, value) => page.fill({ selector: "[data-tool-workspace] input", label }, value);
  await run();
  await alert("请选择音频文件夹");
  assert.equal(await page.evaluate(() => document.querySelector("input[aria-invalid=true]")?.getAttribute("aria-label")), "音频文件夹");
  await folder("音频文件夹", audio);
  await run();
  await alert("请选择视频文件夹");
  const empty = path.join(dir, "empty");
  fs.mkdirSync(empty);
  await folder("视频文件夹", empty);
  await run();
  await alert("无法开始");
  await folder("视频文件夹", video);
  await page.waitFor("显示音视频配对数", () => document.querySelector("[data-tool-workspace] details summary")?.textContent.includes("1 对"));
  await page.click({ selector: "[data-tool-workspace] details summary", textIncludes: "配对清单" });
  await page.waitFor("显示实际配对文件", () => {
    const row = document.querySelector("[data-tool-workspace] details li");
    return row?.textContent.includes("clip.mp4") && row.textContent.includes("clip.wav");
  });
  await page.waitFor("复制视频的首组预计时长", () => [...document.querySelectorAll("[data-tool-workspace] [role=status]")].some((e) => e.textContent.includes("预计输出 10 秒")));
  await page.evaluate(async () => (await import("/src/state/settings.ts")).useSettings.getState().update({ speedFit: true }));
  await page.waitFor("首组改为重新编码至二十秒", () => [...document.querySelectorAll("[data-tool-workspace] [role=status]")].some((e) => e.textContent.includes("预计输出 20 秒") && e.textContent.includes("重新编码")));
  await ui.setOutputDir(page, path.join(dir, "mux-out"), "[data-tool-workspace]");
  await run();
  await page.waitFor("修正后启动成功", () => document.querySelector("[data-tool-workspace] footer")?.textContent.includes("上次：完成 1"));
  await folder("视频文件夹", empty);
  await run();
  await alert("无法开始");
  assert.ok((await page.evaluate(() => document.querySelector("[data-tool-workspace] footer").textContent)).includes("上次：完成 1"));
  await page.click({ selector: "button", label: "清除视频文件夹" });
  await run();
  await alert("请选择视频文件夹");
  await page.evaluate(async () => (await import("/src/state/settings.ts")).useSettings.getState().update({ speedFit: false }));
  await ui.nav(page, "batch", "视频队列");
}
