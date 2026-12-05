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
  let startError;
  mockIPC((command, args) => {
    calls.push({ command, args });
    if (command === "start_jobs") {
      if (startError) throw new Error(startError);
      return new Promise((resolve) => { acceptStart = resolve; });
    }
    if (command === "find_sidecars") return [{ subtitle: null, cover: "auto.png" }];
    if (command === "probe_media") return { video: null, subtitles: [], audio: [] };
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
  const { handleRunFinished, useShutdown, folderToOpen } = await server.ssrLoadModule("/src/state/finish.ts");
  const { DEFAULT_SETTINGS } = await server.ssrLoadModule("/src/lib/backend.ts");
  const settings = { ...DEFAULT_SETTINGS, sound: false, openOutput: false };

  await t.test("倒放缓存随帧率、像素深度和实际片长变化", async () => {
    const { reverseBuffer } = await server.ssrLoadModule("/src/features/tools/reverse.tsx");
    const video = { width: 3840, height: 2160, fps: 60, pixFmt: "yuv420p" };
    const sample = { duration: 2, video };
    assert.equal(reverseBuffer(sample, 1).bytes, 3840 * 2160 * 1.5 * 60);
    assert.equal(reverseBuffer(sample, 3).frames, 120);
    assert.equal(reverseBuffer({ ...sample, video: { ...video, pixFmt: "p010le" } }, 1).bytes, 3840 * 2160 * 3 * 60);
    assert.equal(reverseBuffer({ ...sample, video: { ...video, fps: 0, pixFmt: "unknown" } }, 1).assumed, true);
    assert.equal(reverseBuffer(null, 1), null);
  });

  await t.test("水印区域在画面边缘按源像素裁剪和对齐", async () => {
    const { clipRegion } = await server.ssrLoadModule("/src/components/RegionPicker.tsx");
    const frame = { width: 100, height: 100 };
    const width = (x, width) => clipRegion({ x, y: 0, width, height: 20 }, frame, true).width;
    assert.ok(width(0, 7) < 8);
    assert.equal(width(0, 8), 8);
    assert.equal(width(93, 30), 8);
    assert.equal(width(96, 20), 4);
    assert.equal(width(101, 20), 0);
  });

  await t.test("重载逐项保留原值，取消与扫描期间重新关联均安全", async () => {
    const queue = useQueue.getState();
    queue.addImported({ items: [{ path: "sidecar.mp4", subtitle: "manual.srt", cover: null }], skipped: 0, errors: [] });
    const id = useQueue.getState().items[0].id;
    await queue.reloadSidecars();
    assert.deepEqual(useQueue.getState().attachmentChanges.map((c) => [c.kind, c.before, c.after]),
      [["subtitle", "manual.srt", null], ["cover", null, "auto.png"]]);
    queue.finishReload([]);
    assert.equal(useQueue.getState().items[0].subtitle, "manual.srt");
    await queue.reloadSidecars();
    const changes = useQueue.getState().attachmentChanges;
    queue.setAttachment([id], "subtitle", "updated.srt");
    queue.finishReload(changes);
    const row = useQueue.getState().items[0];
    assert.equal(row.subtitle, "updated.srt");
    assert.equal(row.cover, "auto.png");
    await queue.retryProbe(id);
    const { planBatch } = await server.ssrLoadModule("/src/state/queue.ts");
    assert.equal(planBatch(useQueue.getState().items, false).unreadable, 1);
    useQueue.setState({ items: [] });
  });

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

  await t.test("批次结果保留最终路径，重试仅提交失败项，启动被拒时保留结果", async () => {
    const queue = () => useQueue.getState();
    useQueue.setState({ running: false, items: [], results: [] });
    useSettings.setState({ settings: { ...settings, removeFinished: true, skipDone: false } });
    const paths = ["good.mp4", "failed.mp4", "cancel.mp4", "bad.mp4"];
    queue().addImported({ items: paths.map((path, i) => ({ path, info: null, error: i === 3 ? "损坏" : null })), skipped: 0, errors: [] });
    const [good, failed, cancelled] = queue().items.map((row) => row.id);
    const recipe = { modules: {}, fission: 2 };
    const submit = async (scope) => {
      const pending = queue().start(recipe, scope);
      await new Promise((resolve) => setImmediate(resolve));
      const request = calls.filter((c) => c.command === "start_jobs").at(-1).args.request;
      acceptStart({ seed: 1 });
      await pending;
      return request.tasks.map((task) => task.id);
    };
    assert.deepEqual(await submit(), [good, failed, cancelled]);
    const terminal = (taskId, state, outputs, error = null) => queue().applyEvent({ type: "taskState", taskId, state, outputs, error });
    terminal(good, "done", ["src/one.mp4", "src/two.mp4"]);
    terminal(failed, "failed", ["out/partial.mp4"], "编码失败");
    terminal(cancelled, "cancelled", []);
    queue().applyEvent({ type: "runFinished", done: 1, failed: 1, cancelled: 1 });
    assert.deepEqual(queue().results.map((r) => r.state), ["done", "failed", "cancelled", "skipped"]);
    assert.equal(queue().items.some((i) => i.id === good), false);
    assert.equal(folderToOpen({ ...settings, moveBack: true, outputDir: "out" }, queue().runOutputs), "src");
    const previous = queue().results;
    startError = "无法启动";
    await queue().start(recipe, "failed");
    startError = null;
    assert.deepEqual(queue().results, previous);
    assert.equal(queue().items.find((i) => i.id === failed).state, "failed");
    assert.deepEqual(await submit("failed"), [failed]);
    terminal(failed, "done", ["src/recovered.mp4"]);
    queue().applyEvent({ type: "runFinished", done: 1, failed: 0, cancelled: 0 });
    assert.deepEqual(queue().results.map((r) => r.state), ["done", "done", "cancelled", "skipped"]);
    assert.deepEqual(queue().results[1].outputs, ["out/partial.mp4", "src/recovered.mp4"]);
    assert.deepEqual(queue().results[0].outputs, ["src/one.mp4", "src/two.mp4"]);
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
