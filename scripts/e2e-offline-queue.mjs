import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

// 独立目录里的两个同名视频、一个原路径可接回的文件、一个始终在线的文件。
export async function checkOfflineQueue(session, ui, dir, media) {
  const old = path.join(dir, "original");
  const moved = path.join(dir, "relocated");
  const removable = path.join(dir, "reconnect.mp4");
  const relative = ["first", "second"].map((sub) => path.join(sub, "clip.mp4"));
  for (const [i, rel] of relative.entries()) {
    fs.mkdirSync(path.dirname(path.join(old, rel)), { recursive: true });
    fs.copyFileSync([media.a, media.b][i], path.join(old, rel));
    fs.writeFileSync(path.join(old, rel.replace(".mp4", ".srt")), "1\n00:00:00,000 --> 00:00:01,000\n字幕\n");
    fs.copyFileSync(media.watermark, path.join(old, rel.replace(".mp4", ".png")));
  }
  fs.copyFileSync(media.a, removable);
  let page = session.page;
  await ui.nav(page, "batch", "视频队列");
  await ui.clearQueue(page);
  const previous = await page.evaluate(async () => {
    const store = (await import("/src/state/settings.ts")).useSettings.getState();
    const before = store.settings;
    store.update({ keepQueue: true, recursive: true, autoSubtitle: true, autoCover: true, skipDone: true,
      removeFinished: false, deleteSource: false, moveBack: false, openOutput: false, nameTemplate: "{index}_{name}" });
    return before;
  });
  const snapshot = () => page.evaluate(async () => (await import("/src/state/queue.ts")).useQueue.getState().items
    .map(({ path, sourceRoot, subtitle, cover, offline, state }) => ({ path, sourceRoot, subtitle, cover, offline, state })));
  const waitSaved = async (paths) => {
    const file = path.join(session.configDir, "queue.json");
    for (let i = 0; i < 80; i++) {
      const saved = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).tasks : [];
      if (JSON.stringify(saved.map((t) => t.path)) === JSON.stringify(paths)) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.fail("队列未按顺序保存");
  };
  try {
    await ui.dropOnQueue(page, [old, removable, media.portrait]);
    await ui.waitRows(page, "导入两个同名视频和两个单文件", (rows) => rows.length === 4);
    const before = await snapshot();
    const paths = before.map((t) => t.path);
    assert.deepEqual(paths.slice(0, 2).sort(), relative.map((rel) => path.join(old, rel)).sort());
    await waitSaved(paths);
    await session.stop();
    fs.renameSync(old, moved);
    fs.renameSync(removable, removable + ".away");
    await session.start();
    page = session.page;
    await page.waitFor("三项离线，一项恢复", () => document.body.innerText.includes("已恢复 1 项，3 项离线"));
    assert.deepEqual((await snapshot()).map((t) => t.path), paths);
    await ui.setOutputDir(page, path.join(dir, "recovery-out"));
    await ui.startBatch(page);
    await ui.waitBatchFinished(page);
    const results = await page.evaluate(async () => (await import("/src/state/queue.ts")).useQueue.getState().results);
    assert.deepEqual(results.map((r) => r.state), ["skipped", "skipped", "skipped", "done"]);
    assert.ok(results.slice(0, 3).every((r) => r.reason === "素材离线"));
    await waitSaved(paths.slice(0, 3));
    await session.stop();
    await session.start();
    page = session.page;
    await page.waitFor("再次重启仍有三项离线", () => document.body.innerText.includes("已恢复 0 项，3 项离线"));
    assert.deepEqual((await snapshot()).map((t) => [t.path, t.subtitle, t.cover]), before.slice(0, 3).map((t) => [t.path, t.subtitle, t.cover]));
    fs.renameSync(removable + ".away", removable);
    await page.click({ selector: "button", text: "重新检测" });
    await page.waitFor("原路径找回一项", () => document.body.innerText.includes("本次找回 1 项，2 项离线"));
    await page.click({ selector: "summary", textIncludes: "按原目录找回" });
    await page.queueDialog(moved);
    await page.click({ selector: "button", text: "选择新目录" });
    await page.waitFor("两个子目录分别找回", () => document.body.innerText.includes("本次找回 2 项") && !document.querySelector("li[data-row-index]")?.innerText.includes("素材离线"));
    const after = await snapshot();
    assert.deepEqual(after.map((t) => t.path), paths.slice(0, 3).map((p) => p.replace(old, moved)));
    for (const item of after.slice(0, 2)) {
      assert.equal(item.sourceRoot, moved);
      assert.equal(item.subtitle, item.path.replace(".mp4", ".srt"));
      assert.equal(item.cover, item.path.replace(".mp4", ".png"));
    }
    await waitSaved(after.map((t) => t.path));
    await ui.startBatch(page);
    await ui.waitBatchFinished(page);
    assert.ok((await snapshot()).every((t) => t.state === "done"));
  } finally {
    if (session.page) await session.page.evaluate(async (settings) => (await import("/src/state/settings.ts")).useSettings.getState().update(settings), previous);
  }
}
