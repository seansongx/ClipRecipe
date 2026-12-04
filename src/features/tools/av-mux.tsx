// tool.av-mux 音视频合成。后端：src-tauri/src/tools/av_mux.rs

import ChoiceGroup from "@/components/ChoiceGroup";
import { useEffect, useState } from "react";
import { isTauri } from "@/lib/backend";
import { avMuxHint, type MuxPreview } from "@/lib/tools";
import { useSettings } from "@/state/settings";
import { useTools } from "@/state/tools";
import NumberInput from "@/components/NumberInput";
import ParamField from "@/components/ParamField";
import { Switch } from "@/components/ui/switch";
import { WithUnit } from "./shared/with-unit";
import { defineTool, type ToolFormProps } from "./types";

export type Pairing = "name" | "order" | "random";

export type AvMuxParams = {
  pairing: Pairing;
  /** 保留原声并与新音频混合 */
  keepOriginal: boolean;
  /** 原声音量（%） */
  originalVolume: number;
  /** 新音频音量（%） */
  audioVolume: number;
  /** 音频比视频短时循环 */
  loopAudio: boolean;
};

const PAIRING_HINTS: Record<Pairing, string> = {
  name: "文件名（不含扩展名）相同的音频与视频配成一对，找不到同名音频的视频不处理。",
  order: "两边各按文件名顺序一一配对，多出的文件忽略。",
  random: "每个视频随机取一个音频（可重复）。",
};

function AvMuxForm({ value, onChange }: ToolFormProps<AvMuxParams>) {
  const folders = useTools((s) => s.folders["tool.av-mux"]);
  const seed = useTools((s) => s.avMuxSeed);
  const speedFit = useSettings((s) => s.settings.speedFit);
  const recursive = useSettings((s) => s.settings.recursive);
  const audio = folders?.audio?.trim() ?? "";
  const video = folders?.video?.trim() ?? "";
  const pairing = value.pairing;
  const [sample, setSample] = useState("");
  const [preview, setPreview] = useState<MuxPreview | null>(null);
  useEffect(() => {
    setSample("");
    setPreview(null);
    if (!isTauri || !video || !audio) return;
    let active = true;
    const timer = setTimeout(() => {
      avMuxHint({ video, audio, pairing, recursive, speedFit, seed }).then(
        (result) => { if (active) { setSample(result.hint); setPreview(result); } },
        (e) => { if (active) setSample(`无法估算首组时长：${String(e)}`); },
      );
    }, 300);
    return () => { active = false; clearTimeout(timer); };
  }, [video, audio, pairing, recursive, speedFit, seed]);
  return (
    <>
      <ParamField label="配对" hint={PAIRING_HINTS[value.pairing]}>
        <ChoiceGroup<Pairing>
          label="配对方式"
          value={value.pairing}
          onChange={(pairing) => onChange({ pairing })}
          options={[
            { value: "name", label: "同名" },
            { value: "order", label: "按顺序" },
            { value: "random", label: "随机" },
          ]}
        />
      </ParamField>
      {preview && <PairDetails preview={preview} />}
      <ParamField label="保留原声" hint="开启：与新音频混合；关闭：用新音频替换原声。">
        <Switch
          aria-label="保留原声"
          checked={value.keepOriginal}
          onCheckedChange={(keepOriginal) => onChange({ keepOriginal })}
        />
      </ParamField>
      {value.keepOriginal && (
        <ParamField label="原声音量">
          <WithUnit unit="%">
            <NumberInput
              label="原声音量"
              value={value.originalVolume}
              onChange={(originalVolume) => onChange({ originalVolume })}
              min={0}
              max={400}
              integer
            />
          </WithUnit>
        </ParamField>
      )}
      <ParamField label="新音频音量">
        <WithUnit unit="%">
          <NumberInput
            label="新音频音量"
            value={value.audioVolume}
            onChange={(audioVolume) => onChange({ audioVolume })}
            min={0}
            max={400}
            integer
          />
        </WithUnit>
      </ParamField>
      <ParamField label="循环音频" hint={<>
        {speedFit
          ? "变速适应已开启。适应生效时视频重编码至音频时长；仅在直接复制视频时，短音频才按此开关循环或补静音。"
          : "时长跟随视频，视频直接复制。短音频开启循环后重复播放，关闭则补静音；长音频截断。"}
        {sample && <span className="mt-1 block" role="status">{sample}</span>}
      </>}>
        <Switch aria-label="循环音频" checked={value.loopAudio} onCheckedChange={(loopAudio) => onChange({ loopAudio })} />
      </ParamField>
    </>
  );
}

function PairDetails({ preview }: { preview: MuxPreview }) {
  const uses = new Map<string, number>();
  for (const [, audio] of preview.pairs) uses.set(audio, (uses.get(audio) ?? 0) + 1);
  return (
    <details className="my-2 text-xs">
      <summary className="cursor-pointer">配对清单（{preview.pairs.length} 对）</summary>
      <div className="mt-2 max-h-56 space-y-2 overflow-auto break-all select-text">
        <ol className="list-decimal space-y-1 pl-5">
          {preview.pairs.map(([video, audio]) => <li key={video}>{video}<br />配音：{audio}
            {(uses.get(audio) ?? 0) > 1 && `（共用 ${uses.get(audio)} 次）`}</li>)}
        </ol>
        {preview.unusedVideos.map((p) => <p key={p}>未配对视频：{p}</p>)}
        {preview.unusedAudios.map((p) => <p key={p}>未使用音频：{p}</p>)}
      </div>
    </details>
  );
}

export default defineTool<AvMuxParams>({
  id: "tool.av-mux",
  defaults: { pairing: "name", keepOriginal: false, originalVolume: 100, audioVolume: 100, loopAudio: true },
  inputs: { videos: false, folders: [{ key: "audio", label: "音频文件夹" }, { key: "video", label: "视频文件夹" }] },
  Form: AvMuxForm,
});
