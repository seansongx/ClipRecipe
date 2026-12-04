import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";

export async function checkSilenceAudition(page, ui, dir, ffmpeg) {
  const file = path.join(dir, "silence-gaps.mp4");
  execFileSync(ffmpeg, ["-v", "error", "-y", "-f", "lavfi", "-i", "color=s=160x120:r=25:d=10",
    "-f", "lavfi", "-i", "aevalsrc='if(between(t,2,4)+between(t,7,9),0,0.4*sin(2*PI*440*t))':d=10:s=48000",
    "-c:v", "libx264", "-c:a", "aac", file], { windowsHide: true });
  await ui.nav(page, "batch", "视频队列");
  await ui.clearQueue(page);
  await ui.dropOnQueue(page, [file]);
  await ui.waitRows(page, "导入含两段静音的视频", (rows) => rows.length === 1);
  await ui.openTool(page, "静音移除");
  const within = "[aria-label=静音切点试听]";
  const click = (text) => page.click({ selector: "button", within, text });
  const status = (text) => page.waitFor(text, (scope, text) => document.querySelector(scope)?.innerText.includes(text), [within, text]);
  await page.fill({ selector: "input", label: "保留边距" }, 0.2);
  await click("分析当前视频");
  await status("共 2 段，预计节省 3.2 秒");
  await page.click({ selector: "button", within, textStarts: "第 2 段" });
  const listen = async (kind) => {
    await click("试听" + kind);
    return page.waitFor("播放第二段" + kind, (scope, label) => {
      const audio = document.querySelector(scope + " audio");
      return audio?.getAttribute("aria-label") === label && audio.readyState >= 2 && audio.currentTime > 0 && audio.duration;
    }, [within, kind + " · 第 2 段"]);
  };
  const original = await listen("原片");
  const processed = await listen("处理后");
  assert.ok(Math.abs(original - processed - 1.6) < 0.06);
  await ui.choose(page, "加速", "[data-tool-workspace]");
  await status("请重新分析");
  assert.equal(await page.evaluate((s) => document.querySelector(s + " audio") !== null, within), false);
  await click("分析当前视频");
  await status("共 2 段，预计节省 2.4 秒");
  await page.click({ selector: "button", within, textStarts: "第 2 段" });
  assert.ok(Math.abs(original - await listen("处理后") - 1.2) < 0.06);
  // 在按钮出现时立即取消，避免短测试素材在两次桌面指令之间已分析完毕。
  await page.evaluate(async (scope) => {
    const root = document.querySelector(scope);
    const button = (text) => [...root.querySelectorAll("button")].find((b) => b.textContent === text);
    button("分析当前视频").click();
    await Promise.resolve();
    button("取消").click();
  }, within);
  await status("已取消");
  await click("分析当前视频");
  await status("共 2 段，预计节省 2.4 秒");
  await ui.nav(page, "batch", "视频队列");
}
