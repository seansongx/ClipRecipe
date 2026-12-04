import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

// --verify-explorer 才会打开真实资源管理器。只核对本轮临时目录，只关闭本次新开的测试窗口。
async function verifyExplorerSelection(page, within, expected) {
  if (!process.argv.includes("--verify-explorer")) return;
  assert.ok(fs.statSync(expected).size > 0);
  const shell = (script) => execFileSync("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-STA", "-Command",
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)\n" + script,
  ], { encoding: "utf8", windowsHide: true, timeout: 25000, env: { ...process.env, CLIPRECIPE_E2E_EXPECTED: expected } }).trim();
  const init = "$shell = New-Object -ComObject Shell.Application";
  const previous = shell(init + "\n@($shell.Windows() | ForEach-Object { [string]$_.HWND }) -join ','");
  await page.click({ selector: "button", within, label: `定位 ${expected}` });
  const selected = shell(`${init}
    $existing = @('${previous.replace(/[^0-9,]/g, "")}' -split ',')
    $file = $env:CLIPRECIPE_E2E_EXPECTED
    $dir = [IO.Path]::GetDirectoryName($file)
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    do {
      foreach ($window in $shell.Windows()) {
        if ($window.Document.Folder.Self.Path -ne $dir) { continue }
        $items = $window.Document.SelectedItems()
        if ($items.Count -eq 1 -and $items.Item(0).Path -eq $file) {
          $items.Item(0).Path
          # 已有窗口可能含用户的其他标签页，保留它。
          if ($existing -notcontains [string]$window.HWND) { $window.Quit() }
          exit 0
        }
      }
      Start-Sleep -Milliseconds 200
    } while ([DateTime]::UtcNow -lt $deadline)
    throw "Explorer did not select the expected output: $file"
  `);
  assert.equal(path.normalize(selected).toLowerCase(), path.normalize(expected).toLowerCase());
  console.log(`Explorer selected: ${selected}`);
}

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

export async function checkBgmAudition(page, ui, dir, media, ffmpeg) {
  await ui.nav(page, "batch", "视频队列");
  await ui.clearQueue(page);
  await ui.dropOnQueue(page, [media.a]);
  await ui.waitRows(page, "导入试听视频", (rows) => rows.length === 1);
  const music = path.join(dir, "audition.wav");
  execFileSync(ffmpeg, ["-y", "-loglevel", "error", "-f", "lavfi", "-i", "sine=frequency=1000:duration=1", music], { windowsHide: true });
  const previous = await page.evaluate(async (path) => {
    const recipe = (await import("/src/state/recipe.ts")).useRecipe.getState();
    const settings = (await import("/src/state/settings.ts")).useSettings.getState();
    const before = { recipe: recipe.recipe, mute: settings.settings.mutePreview };
    recipe.replace({ modules: { "pipe.fps": { enabled: false }, "pipe.bgm": { enabled: true, source: { mode: "file", path } } } });
    settings.update({ mutePreview: true });
    return before;
  }, music);
  try {
    await page.waitFor("只提示当前启用的背景音", () => document.querySelector("[aria-label=效果预览]")?.innerText.includes("背景音未参与画面预览"));
    await page.click({ selector: "button", text: "试听背景音" });
    const mutedPlayer = () => page.waitFor("试听播放器加载混音并保持默认静音", () => {
      const audio = document.querySelector("[role=dialog] audio");
      return audio?.muted && audio.readyState >= 2 && audio.duration > 0 && audio.duration <= 5.1;
    });
    await mutedPlayer();
    await page.click({ selector: "[role=dialog] button", text: "仅本次取消静音" });
    await page.waitFor("仅本次开启声音并播放", () => {
      const audio = document.querySelector("[role=dialog] audio");
      return audio && !audio.muted && !audio.paused && audio.currentTime > 0;
    });
    await ui.closeDialog(page);
    await ui.expandModule(page, "背景音");
    await page.click({ selector: "aside button", text: "试听 5 秒" });
    await mutedPlayer();
    await ui.closeDialog(page);
    await ui.setSwitch(page, "背景音", false);
    await page.waitFor("停用后移除提示和试听入口", () => !document.querySelector("[aria-label=效果预览]")?.innerText.includes("未参与画面预览"));
  } finally {
    await page.evaluate(async ({ recipe, mute }) => {
      (await import("/src/state/preview.ts")).usePreview.getState().close();
      (await import("/src/state/recipe.ts")).useRecipe.getState().replace(recipe);
      (await import("/src/state/settings.ts")).useSettings.getState().update({ mutePreview: mute });
    }, previous);
  }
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
  await verifyExplorerSelection(page, "[data-tool-workspace]", path.join(dir, "mux-out", "clip.mp4"));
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

export async function checkBatchResults(page, ui, dir, media) {
  const root = path.join(dir, "run-results");
  fs.mkdirSync(root);
  const good = path.join(root, "good.mp4");
  const failed = path.join(root, "retry.mp4");
  fs.copyFileSync(media.a, good);
  fs.copyFileSync(media.b, failed);
  await ui.nav(page, "batch", "视频队列");
  await ui.clearQueue(page);
  const previous = await page.evaluate(async () => {
    const store = (await import("/src/state/settings.ts")).useSettings.getState();
    const before = store.settings;
    store.update({ removeFinished: true, moveBack: true, deleteSource: false, skipDone: false, outByName: true,
      nameTemplate: "{name}_result", openOutput: false });
    return before;
  });
  try {
    await ui.dropOnQueue(page, [good, failed]);
    await ui.waitRows(page, "两个测试视频已导入", (rows) => rows.length === 2);
    await ui.setOutputDir(page, path.join(root, "out"));
    // 用普通文件占用此任务的输出子目录；预览仍可正常读取两段源视频。
    const blockedDir = path.join(root, "out", "retry");
    fs.writeFileSync(blockedDir, "output directory conflict", { flag: "wx" });
    await ui.startBatch(page);
    await ui.waitBatchFinished(page);
    const open = () => page.click({ selector: "button", text: "查看批次结果" });
    await open();
    await page.waitFor("成功项移除后仍保留结果", () => document.querySelector("[role=dialog]")?.textContent.includes("成功 1 · 失败 1"));
    const output = path.join(root, "good_result.mp4");
    assert.ok(fs.statSync(output).size > 0);
    fs.renameSync(output, output + ".offline");
    await page.click({ selector: "[role=dialog] button", label: `定位 ${output}` });
    await page.waitFor("定位失败在结果内提示", () => document.querySelector("[role=dialog] [role=alert]")?.textContent.includes("找不到输出"));
    fs.renameSync(output + ".offline", output);
    fs.renameSync(blockedDir, path.join(root, "resolved-conflict"));
    await page.click({ selector: "[role=dialog] button", text: "按当前配方重试失败项（1）" });
    await page.waitFor("重试结束且两项已从队列移除", async () => {
      const q = (await import("/src/state/queue.ts")).useQueue.getState();
      return !q.running && q.items.length === 0 && q.lastRun?.done === 1;
    });
    await open();
    await page.waitFor("保留两项的最终成品", () => {
      const dialog = document.querySelector("[role=dialog]");
      return dialog?.textContent.includes("成功 2 · 失败 0") && dialog.querySelectorAll("button[aria-label^='定位 ']").length === 2;
    });
    assert.deepEqual(fs.readdirSync(root).filter((f) => f.includes("_result")).sort(), ["good_result.mp4", "retry_result.mp4"]);
    const remaining = fs.readdirSync(path.join(root, "out"), { recursive: true, withFileTypes: true });
    assert.ok(remaining.every((entry) => entry.isDirectory()));
    await verifyExplorerSelection(page, "[role=dialog]", output);
    await verifyExplorerSelection(page, "[role=dialog]", path.join(root, "retry_result.mp4"));
    await page.click({ selector: "[data-slot=dialog-close]" });
  } finally {
    await page.evaluate(async (settings) => (await import("/src/state/settings.ts")).useSettings.getState().update(settings), previous);
  }
}
