import assert from "node:assert/strict";

// 在隔离的开发会话中通过真实控件操作；任务来自调试面板，源文件删除开关只在空闲时切换。
export async function checkQueueControls(page) {
  const click = (selector, text) => page.click({ selector, text });
  const dialogAction = (text) => click("[role=alertdialog] button", text);
  const settings = () => page.evaluate(async () => (await import("/src/state/settings.ts")).useSettings.getState().settings);
  const initial = await settings();
  const trash = { selector: "label", textIncludes: "移入回收站（" };
  try {
    await click("#nav-settings");
    await click("[role=tab]", "完成后");
    await click("[role=switch][aria-label=处理后删除源视频]");
    await dialogAction("开启");
    await page.click(trash);
    assert.equal((await settings()).deleteToTrash, true);
    await dialogAction("取消");
    assert.equal((await settings()).deleteToTrash, true);
    await page.click(trash);
    await dialogAction("确认永久删除");
    assert.equal((await settings()).deleteToTrash, false);
    await click("[role=switch][aria-label=处理后删除源视频]");
    await click("[role=switch][aria-label=处理后删除源视频]");
    await page.waitFor("再次开启时提示最终的永久删除方式", () => document.querySelector("[role=alertdialog]")?.textContent.includes("永久删除（无法恢复）"));
    await dialogAction("取消");
    assert.equal((await settings()).deleteSource, false);

    await click("#nav-batch");
    await page.evaluate(async () => {
      const { useDebug } = await import("/src/debug/store.ts");
      useDebug.getState().setSimulation("queueStates", true);
      const { useSettings } = await import("/src/state/settings.ts");
      useSettings.getState().update({ confirmRemove: true });
    });
    const waiting = await page.evaluate(async () => (await import("/src/state/queue.ts")).useQueue.getState().items
      .filter((item) => item.state === "waiting").map(({ id, name }) => ({ id, name })));
    assert.equal(waiting.length, 2);
    for (const [index, item] of waiting.entries()) {
      await click("li p[data-path]", item.name);
      if (index === 0) await click("button", "移除");
      else await page.key("Delete", "Delete", 46);
      await dialogAction("删除");
      await page.waitFor("选中的等待项保留并显示已取消", async (id) => {
        const { useQueue } = await import("/src/state/queue.ts");
        return useQueue.getState().items.find((row) => row.id === id)?.state === "cancelled";
      }, [item.id]);
    }

    await page.click({ selector: "[aria-label=按状态筛选] button", textStarts: "失败" });
    const visible = () => page.evaluate(() => [...document.querySelectorAll("li[data-row-index]")].map((row) => row.id.slice("queue-row-".length)));
    const selected = () => page.evaluate(async () => [...(await import("/src/state/queue.ts")).useQueue.getState().selected]);
    const menu = async (textStarts) => {
      await page.click({ selector: "button[aria-label=更多]", within: "section:has(> header h1)" });
      await page.click({ selector: "[role=menuitem]", textStarts });
    };
    const expected = await visible();
    assert.ok(expected.length > 0 && expected.length < 10);
    await menu("全选");
    assert.deepEqual(await selected(), expected);
    await menu("反选");
    assert.deepEqual(await selected(), []);
    await page.evaluate(() => document.querySelector("[role=listbox][aria-label=视频队列]").focus());
    await page.key("a", "KeyA", 65, 2);
    assert.deepEqual(await selected(), expected);
    await page.click({ selector: "[aria-label=按状态筛选] button", textStarts: "全部" });
    await menu("全选");
    assert.deepEqual(await selected(), await visible());
  } finally {
    await page.evaluate(async (previous) => {
      const { useDebug } = await import("/src/debug/store.ts");
      useDebug.getState().setSimulation("queueStates", false);
      const { useSettings } = await import("/src/state/settings.ts");
      useSettings.getState().update(previous);
    }, initial);
  }
}
