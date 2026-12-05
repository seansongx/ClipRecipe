// tool.reverse 视频倒放。后端：src-tauri/src/tools/reverse.rs
// 画面倒放，音频一起倒放或去掉；长视频分段倒放再逆序拼接，避免内存耗尽。

import NumberInput from "@/components/NumberInput";
import ParamField from "@/components/ParamField";
import { Switch } from "@/components/ui/switch";
import { useSelectedVideo } from "@/state/selection";
import { formatSize } from "@/lib/format";
import type { MediaInfo } from "@/lib/backend";
import { defineTool, VIDEO_INPUTS, type ToolFormProps } from "./types";

export type ReverseParams = {
  /** 去掉音频（否则音频一起倒放） */
  removeAudio: boolean;
  /** 每段时长（秒） */
  chunkSeconds: number;
};

/** 单段反序需要同时保留的解码帧。未知像素格式显示参考格式。 */
export function reverseBuffer(info: MediaInfo | null, chunkSeconds: number) {
  const video = info?.video;
  if (!video || !info || !(info.duration > 0 && video.width > 0 && video.height > 0 && chunkSeconds > 0)) return null;
  const fps = video.fps > 0 && video.fps <= 1000 ? video.fps : 25;
  const frames = Math.max(1, Math.round(Math.min(info.duration, chunkSeconds) * fps));
  const format = video.pixFmt;
  const planar = /^yuv(j?)(420|422|444)p(?:(9|10|12|14|16)(?:le|be))?$/.exec(format);
  const packed: Record<string, number> = { nv12: 1.5, nv21: 1.5, p010le: 3, p016le: 3, yuyv422: 2, rgb24: 3, bgr24: 3, rgba: 4, bgra: 4, gray: 1 };
  const density = planar ? ({ "420": 1.5, "422": 2, "444": 3 }[planar[2]] ?? 3) * (planar[3] ? 2 : 1) : packed[format];
  return { fps, frames, assumed: density === undefined, bytes: frames * video.width * video.height * (density ?? 1.5) };
}

function ReverseForm({ value, onChange }: ToolFormProps<ReverseParams>) {
  const sample = useSelectedVideo()?.item;
  const info = sample?.info ?? null;
  const buffer = reverseBuffer(info, value.chunkSeconds);
  return (
    <>
      <ParamField label="去掉音频" hint="关闭时音频与画面一起倒放。">
        <Switch
          aria-label="去掉音频"
          checked={value.removeAudio}
          onCheckedChange={(removeAudio) => onChange({ removeAudio })}
        />
      </ParamField>
      <ParamField
        label="分段时长"
        hint="每段单独倒放后再拼接。减小分段时长可以减少同时缓存的帧数。"
      >
        <div className="flex items-center gap-1.5">
          <NumberInput
            label="分段时长"
            value={value.chunkSeconds}
            onChange={(chunkSeconds) => onChange({ chunkSeconds })}
            min={0.5}
            max={120}
            step={0.5}
          />
          <span className="text-xs text-muted-foreground">秒</span>
        </div>
      </ParamField>
      <p role="status" className="mt-2 text-xs text-muted-foreground">
        {buffer && info?.video ? `${sample?.name} · ${info.video.width}×${info.video.height} · ${Number(buffer.fps.toFixed(2))} fps：每段最多约 ${buffer.frames} 帧，画面缓存约 ${formatSize(buffer.bytes)}${buffer.assumed ? "（按 8 位 YUV 4:2:0 估算）" : ""}。音频、编解码器与并行任务另占内存。` : "选择已读取的视频可估算单段画面缓存。"}
      </p>
    </>
  );
}

export default defineTool<ReverseParams>({
  id: "tool.reverse",
  defaults: { removeAudio: false, chunkSeconds: 3 },
  inputs: VIDEO_INPUTS,
  Form: ReverseForm,
});
