// 队列取消与批次结束动作的状态回归。Tauri IPC 全部使用替身，不执行系统动作。
import assert from "node:assert/strict";
import test from "node:test";
import { clearMocks, mockIPC } from "@tauri-apps/api/mocks";
import { createServer } from "vite";

test("队列操作", async (t) => {
  const server = await createServer({ server: { middlewareMode: true, hmr: false, watch: null }, appType: "custom" });
  globalThis.window = { crypto: globalThis.crypto };
  const calls = [];
  let acknowledgeCancel = true;
  let rejectShutdownCancel = false;
  let acceptStart;
  mockIPC((command, args) => {
    calls.push({ command, args });
    if (command === "start_jobs") return new Promise((resolve) => { acceptStart = resolve; });
    if (command === "cancel_task") return acknowledgeCancel;
    if (command === "cancel_shutdown" && rejectShutdownCancel) throw new Error("取消请求失败");
  }, { shouldMockEvents: true });
  t.after(async () => {
    await server.close();
    clearMocks();
    delete globalThis.window;
  });
  const { useSettings } = await server.ssrLoadModule("/src/state/settings.ts");
  const { useQueue } = await server.ssrLoadModule("/src/state/queue.ts");
  const { handleRunFinished, useShutdown } = await server.ssrLoadModule("/src/state/finish.ts");
  const { DEFAULT_SETTINGS } = await server.ssrLoadModule("/src/lib/backend.ts");
  const settings = { ...DEFAULT_SETTINGS, sound: false, openOutput: false };

  await t.test("启动尚未返回时移除等待项，后端确认前保留条目", async () => {
    useSettings.setState({ settings: { ...settings, deleteSource: true } });
    const queue = () => useQueue.getState();
    queue().addImported({ items: [{ path: "test.mp4", info: null, error: null }], skipped: 0, errors: [] });
    const id = queue().items[0].id;
    const started = queue().start({ modules: {}, fission: 1 });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(typeof acceptStart, "function");
    queue().remove([id]);
    assert.equal(queue().items[0].state, "waiting");
    assert.ok(!calls.some((call) => call.command === "cancel_task"));
    acceptStart({ seed: 1 });
    await started;
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls.filter((call) => call.command === "cancel_task").map((call) => call.args.id), [id]);
    assert.equal(queue().items[0].state, "waiting");
    acknowledgeCancel = false;
    await queue().cancel(id);
    assert.equal(queue().items[0].state, "waiting");
    queue().applyEvent({ type: "taskState", taskId: id, state: "cancelled", outputs: [] });
    assert.equal(queue().items[0].state, "cancelled");
    assert.deepEqual(queue().items[0].outputs, []);
  });

  await t.test("仅自然结束且全部成功时关机或退出；每次都清除预约", async () => {
    const timers = t.mock.timers;
    timers.enable({ apis: ["setTimeout"] });
    const cases = [
      [1, 0, 0, false, true],  // 全部成功
      [0, 2, 0, false, false], // 全部失败
      [1, 1, 0, false, false], // 部分失败
      [1, 0, 1, false, false], // 部分取消
      [0, 0, 2, false, false], // 全部取消
      [1, 0, 0, true, false],  // 点停止时最后一个任务恰好完成
      [0, 0, 0, false, false],
    ];
    for (const afterAll of ["shutdown", "quit"]) {
      for (const [done, failed, cancelled, stopped, expected] of cases) {
        if (stopped) {
          useQueue.setState({ running: true, stopRequested: false });
          await useQueue.getState().stop();
          assert.equal(useQueue.getState().stopRequested, true);
        }
        calls.length = 0;
        useSettings.setState({ settings: { ...settings, afterAll } });
        handleRunFinished({ done, failed, cancelled }, [], stopped);
        timers.tick(1600);
        const actions = calls.map((c) => c.command).filter((c) => ["schedule_shutdown", "quit_app"].includes(c));
        assert.deepEqual(actions, expected ? [afterAll === "shutdown" ? "schedule_shutdown" : "quit_app"] : []);
        assert.equal(useSettings.getState().settings.afterAll, "none");
        if (expected && afterAll === "shutdown") {
          assert.equal(useShutdown.getState().remaining, 30);
          rejectShutdownCancel = true;
          await useShutdown.getState().cancel();
          assert.equal(useShutdown.getState().remaining, 30);
          rejectShutdownCancel = false;
          await useShutdown.getState().cancel();
          assert.equal(useShutdown.getState().remaining, null);
        }
      }
    }
  });
});
