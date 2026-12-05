//! 独立工具（`tool.*`）：开始、停止、取消单项。进度与日志通过 `tool-event` 事件推送
//! （内容同 `job-event` 的 [`JobEvent`]；任务 ID 为工作项 ID，进度的 `round`/`rounds` 为第几步/共几步）。
//! 同一时间只运行一个工具；与批量处理互不影响。

use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::Arc;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, State};

use super::{blocking, AppState};
use crate::ffmpeg::{self, encoders, CancelToken, EncoderCaps};
use crate::jobs::{JobEvent, TaskSpec};
use crate::model::rng::random_seed;
use crate::model::Settings;
use crate::pipeline::modules::BitrateParams;
use crate::preview::PreviewResult;
use crate::tools::preview::{render_tool_preview as render_tool_preview_impl, ToolPreviewSpec};
use crate::tools::remove_silence::{self, RemoveSilenceParams, SilenceReport, SilenceSample};
use crate::tools::{self, runner, PlannedItem, ToolRunConfig};

fn silence_token(state: &AppState, request: u32) -> Result<CancelToken, String> {
    let token = CancelToken::new();
    let mut slot = state.silence_preview.lock().map_err(|e| e.to_string())?;
    if let Some((_, old)) = slot.replace((request, token.clone())) {
        old.cancel();
    }
    Ok(token)
}

#[tauri::command]
pub fn cancel_silence_preview(state: State<'_, AppState>, request: u32) -> Result<(), String> {
    let mut slot = state.silence_preview.lock().map_err(|e| e.to_string())?;
    if slot.as_ref().is_some_and(|(id, _)| *id == request) {
        if let Some((_, token)) = slot.take() {
            token.cancel();
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn analyze_silence(
    state: State<'_, AppState>,
    request: u32,
    path: PathBuf,
    params: RemoveSilenceParams,
) -> Result<SilenceReport, String> {
    let token = silence_token(&state, request)?;
    blocking(move || remove_silence::analyze_silence(&ffmpeg::locate(), &path, &params, &token))
        .await?
}

#[tauri::command]
pub async fn render_silence_sample(
    state: State<'_, AppState>,
    request: u32,
    path: PathBuf,
    sample: SilenceSample,
) -> Result<String, String> {
    let token = silence_token(&state, request)?;
    let dir = state.preview_dir.clone();
    blocking(move || {
        remove_silence::render_silence_sample(&ffmpeg::locate(), &path, &sample, &dir, &token)
    })
    .await?
}

#[tauri::command]
pub async fn analyze_video_cuts(
    state: State<'_, AppState>,
    request: u32,
    path: PathBuf,
    tool: String,
    params: Value,
) -> Result<SilenceReport, String> {
    use tools::analysis::{complement, run_analysis, segments_from_cuts, Interval};
    use tools::common::cutlist::{keep_pieces, Piece, SourceFormat, Timeline};
    use tools::{remove_still, smart_trim, split};
    let token = silence_token(&state, request)?;
    blocking(move || {
        let paths = ffmpeg::locate();
        let info = ffmpeg::probe(&paths.ffprobe, &path)?;
        let format = SourceFormat::from_info(&info)?;
        let duration = format.duration;
        let pieces = match tool.as_str() {
            split::ID => {
                let params: split::SplitParams =
                    serde_json::from_value(params).map_err(|e| e.to_string())?;
                let mut cuts = split::plan_cuts(&params, duration)?;
                if params.mode == split::SplitMode::Scene {
                    cuts = run_analysis(
                        &paths.ffmpeg,
                        &path,
                        &info,
                        &params.scene_detect(),
                        &token,
                        |_| {},
                    )
                    .map_err(|e| e.to_string())?;
                }
                return Ok(SilenceReport {
                    duration,
                    output_duration: duration,
                    intervals: segments_from_cuts(&cuts, duration),
                });
            }
            remove_still::ID => {
                let params: remove_still::RemoveStillParams =
                    serde_json::from_value(params).map_err(|e| e.to_string())?;
                params.validate()?;
                let stills = run_analysis(
                    &paths.ffmpeg,
                    &path,
                    &info,
                    &params.detect(),
                    &token,
                    |_| {},
                )
                .map_err(|e| e.to_string())?;
                if stills.is_empty() {
                    return Ok(SilenceReport {
                        duration,
                        output_duration: duration,
                        intervals: vec![],
                    });
                }
                match remove_still::still_pieces(&stills, &format) {
                    Ok(pieces) => pieces,
                    Err(_) => {
                        return Ok(SilenceReport {
                            duration,
                            output_duration: 0.0,
                            intervals: vec![Interval::new(0.0, duration)],
                        })
                    }
                }
            }
            smart_trim::ID => {
                let params: smart_trim::SmartTrimParams =
                    serde_json::from_value(params).map_err(|e| e.to_string())?;
                params.validate()?;
                let cuts = run_analysis(
                    &paths.ffmpeg,
                    &path,
                    &info,
                    &params.detect(),
                    &token,
                    |_| {},
                )
                .map_err(|e| e.to_string())?;
                let kept = smart_trim::plan_trim(
                    &cuts,
                    duration,
                    params.max_head_seconds,
                    params.max_tail_seconds,
                )
                .kept(duration);
                keep_pieces(&[kept], &format)
            }
            _ => return Err("当前工具不支持切点分析".into()),
        };
        let kept = pieces
            .iter()
            .filter_map(|p| match p {
                Piece::Main { start, end, .. } => Some(Interval::new(*start, *end)),
                _ => None,
            })
            .collect::<Vec<_>>();
        Ok(SilenceReport {
            duration,
            output_duration: Timeline::cut(pieces).duration(),
            intervals: complement(&kept, duration, 0.0),
        })
    })
    .await?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartToolRequest {
    /// 工具 ID，如 `tool.remux`
    tool: String,
    /// 工具参数（前端 features/tools/<工具>.tsx 的参数）；null 为默认
    #[serde(default)]
    params: Value,
    /// 队列中要处理的视频（声明了 videos 输入的工具）
    #[serde(default)]
    videos: Vec<TaskSpec>,
    /// 文件夹输入：键为工具声明的文件夹键
    #[serde(default)]
    folders: BTreeMap<String, String>,
    settings: Settings,
    #[serde(default)]
    output_dir: String,
    /// 流水线的码率设置（`pipe.bitrate`），工具沿用它
    #[serde(default)]
    bitrate: Option<BitrateParams>,
    #[serde(default)]
    seed: Option<u64>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StartToolResponse {
    seed: u64,
    /// 规划出的工作项（事件里的任务 ID 即这些 ID）
    items: Vec<PlannedItem>,
}

pub(crate) fn is_running(state: &AppState) -> Result<bool, String> {
    Ok(state
        .tool_run
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .is_some_and(|r| !r.is_finished()))
}

#[derive(Serialize)]
pub struct ToolPlanRow {
    label: String,
    inputs: Vec<String>,
    notes: Vec<String>,
}

#[tauri::command]
pub async fn preview_tool_plan(request: StartToolRequest) -> Result<Vec<ToolPlanRow>, String> {
    blocking(move || tool_plan_rows(request)).await?
}

fn tool_plan_rows(request: StartToolRequest) -> Result<Vec<ToolPlanRow>, String> {
    use crate::tools::common::merge_engine::{
        lossless_problem, middle_paths, output_stem, MergeMode, MergeOptions, Segment,
    };
    use crate::tools::output::{self, plan_tool_output, ToolOutputRequest};
    use crate::tools::{folder_merge, merge, remux, subtitle_extract};
    let params = &request.params;
    let settings = &request.settings;
    let mut rows = Vec::new();
    if matches!(request.tool.as_str(), remux::ID | subtitle_extract::ID) {
        for video in &request.videos {
            let info = video.info.clone().map(Ok).unwrap_or_else(|| {
                ffmpeg::probe(&ffmpeg::locate().ffprobe, std::path::Path::new(&video.path))
            });
            let notes = info
                .and_then(|info| {
                    if request.tool == remux::ID {
                        let params =
                            serde_json::from_value(params.clone()).map_err(|e| e.to_string())?;
                        Ok(remux::build_args(&params, &info, "", "")?.tracks)
                    } else {
                        let params =
                            serde_json::from_value(params.clone()).map_err(|e| e.to_string())?;
                        let tracks = subtitle_extract::plan_tracks(&params, &info)?;
                        if tracks.is_empty() {
                            Ok(vec![if info.subtitles.is_empty() {
                                "跳过：没有内嵌字幕"
                            } else {
                                "跳过：没有匹配字幕轨"
                            }
                            .into()])
                        } else {
                            Ok(tracks
                                .iter()
                                .map(|t| format!("字幕轨 {} → {}.{}", t.number, t.suffix, t.ext))
                                .collect())
                        }
                    }
                })
                .unwrap_or_else(|e| vec![e]);
            rows.push(ToolPlanRow {
                label: video.path.clone(),
                inputs: vec![],
                notes,
            });
        }
        return Ok(rows);
    }
    if !matches!(request.tool.as_str(), merge::ID | folder_merge::ID) {
        return Err("当前工具不支持分组预检".into());
    }
    let tool = tools::create(&request.tool, params.clone())?;
    let folders: BTreeMap<_, _> = request
        .folders
        .iter()
        .map(|(k, v)| (k.clone(), PathBuf::from(v.trim())))
        .collect();
    let grouping = params["grouping"]
        .as_str()
        .unwrap_or(if request.tool == folder_merge::ID {
            "subfolder"
        } else {
            "all"
        });
    if request.tool == folder_merge::ID && grouping == "subfolder" {
        if let Some(root) = folders.get(folder_merge::SOURCE) {
            let groups = folder_merge::scan_groups(root, settings.recursive)?;
            let empty = groups.iter().all(|(_, files)| files.is_empty());
            for (label, files) in groups {
                if files.is_empty() {
                    rows.push(ToolPlanRow {
                        label,
                        inputs: vec![],
                        notes: vec!["空组，跳过".into()],
                    });
                }
            }
            if empty {
                return Ok(rows);
            }
        }
    }
    let items = runner::plan_seeded(
        tool.as_ref(),
        &request.videos,
        &folders,
        settings,
        request.seed.unwrap_or(0),
    )?;
    let total = items.len();
    let options: MergeOptions =
        serde_json::from_value(params.clone()).map_err(|e| e.to_string())?;
    let ffprobe = ffmpeg::locate().ffprobe;
    let mut reserved = std::collections::HashSet::new();
    for item in items {
        let first = &item.inputs[0];
        let stems = item
            .inputs
            .iter()
            .map(|i| output::output_stem(&i.path, settings))
            .collect::<Result<Vec<_>, _>>()?;
        let fallback = if request.tool == folder_merge::ID && grouping != "everyN" {
            item.label.clone()
        } else {
            format!("{}_merged", stems[0])
        };
        let stem = output_stem(
            &stems,
            params["joinNames"].as_bool().unwrap_or(false),
            &fallback,
        );
        let mut rng = crate::model::SeededRng::derive(
            crate::model::rng::mix_seed(request.seed.unwrap_or(0), item.number as u64),
            &request.tool,
        );
        let mut middles = if options.middle_enabled {
            middle_paths(&options.middle, item.inputs.len(), &mut rng)?
        } else {
            vec![]
        }
        .into_iter();
        let mut segments = Vec::new();
        for input in &item.inputs {
            let info = input
                .info
                .clone()
                .map(Ok)
                .unwrap_or_else(|| ffmpeg::probe(&ffprobe, &input.path))?;
            segments.push(Segment::whole(input.path.clone(), info));
            if let Some(path) = middles.next() {
                let info = ffmpeg::probe(&ffprobe, &path)?;
                segments.push(Segment::whole(path, info));
            }
        }
        let inputs = segments
            .iter()
            .map(|s| s.path.to_string_lossy().into_owned())
            .collect();
        let mut notes = Vec::new();
        let lossless = if options.mode == MergeMode::Lossless {
            if let Some(reason) = lossless_problem(&segments) {
                if !options.fallback_reencode {
                    rows.push(ToolPlanRow {
                        label: item.label,
                        inputs,
                        notes: vec![format!("无法无损合并：{reason}")],
                    });
                    continue;
                }
                notes.push(format!("将重编码：{reason}"));
                false
            } else {
                true
            }
        } else {
            false
        };
        let ext = if lossless {
            let codec = segments[0]
                .info
                .video
                .as_ref()
                .map_or("", |v| v.codec.as_str());
            tools::media::copy_container(settings, &first.path, codec)
        } else {
            crate::pipeline::output_extension(settings, &first.path)
        };
        let spec = tools::OutputSpec::file(&ext).stem(stem);
        let protected = item
            .inputs
            .iter()
            .map(|i| i.path.clone())
            .collect::<Vec<_>>();
        let plan = plan_tool_output(
            &ToolOutputRequest {
                input: &first.path,
                source_root: first.source_root.as_deref(),
                output_dir: Some(std::path::Path::new(request.output_dir.trim())),
                settings,
                number: item.number,
                total,
                spec: &spec,
                protected: &protected,
            },
            |p| p.exists(),
            |p| reserved.contains(&crate::jobs::output::path_key(p)),
        )?;
        notes.push(format!("预计输出：{}", plan.path.display()));
        reserved.insert(crate::jobs::output::path_key(&plan.path));
        if grouping == "everyN"
            && item.inputs.len() < params["groupSize"].as_u64().unwrap_or(2) as usize
        {
            notes.push("末组不足指定数量，仍会导出".into());
        }
        rows.push(ToolPlanRow {
            label: item.label,
            inputs,
            notes,
        });
    }
    Ok(rows)
}

/// 开始运行一个工具。已有工具在运行时返回错误。
#[tauri::command]
pub async fn start_tool(
    app: AppHandle,
    state: State<'_, AppState>,
    request: StartToolRequest,
) -> Result<StartToolResponse, String> {
    if is_running(&state)? {
        return Err("已有工具在运行".into());
    }
    let tool = tools::create(&request.tool, request.params)?;
    let folders: BTreeMap<String, PathBuf> = request
        .folders
        .into_iter()
        .filter(|(_, v)| !v.trim().is_empty())
        .map(|(k, v)| (k, PathBuf::from(v.trim())))
        .collect();
    let settings = request.settings;
    let videos = request.videos;
    let plan_tool = Arc::clone(&tool);
    let plan_settings = settings.clone();
    // 规划与执行用同一个种子（规划阶段的打乱 / 随机配对也可复现）
    let seed = request.seed.unwrap_or_else(random_seed);
    let items = blocking(move || {
        runner::plan_seeded(plan_tool.as_ref(), &videos, &folders, &plan_settings, seed)
    })
    .await??;

    let paths = ffmpeg::locate();
    let gpu_settings = settings.clone();
    let ffmpeg_path = paths.ffmpeg.clone();
    let encoders = blocking(move || {
        if gpu_settings.gpu {
            encoders::cached(&ffmpeg_path)
        } else {
            EncoderCaps::software_only()
        }
    })
    .await?;
    let output_dir = request.output_dir.trim();
    let config = ToolRunConfig {
        paths,
        encoders,
        settings,
        output_dir: (!output_dir.is_empty()).then(|| PathBuf::from(output_dir)),
        bitrate: request.bitrate.unwrap_or_default(),
        seed,
        temp_root: None,
    };
    let summaries = items.iter().map(|i| i.summary()).collect();
    let sink = move |event: JobEvent| {
        let _ = app.emit("tool-event", event);
    };

    let mut run = state.tool_run.lock().map_err(|e| e.to_string())?;
    if run.as_ref().is_some_and(|r| !r.is_finished()) {
        return Err("已有工具在运行".into());
    }
    *run = Some(runner::start(config, tool, items, Arc::new(sink)));
    Ok(StartToolResponse {
        seed,
        items: summaries,
    })
}

/// 只探测首组配对，供工作区显示预计时长及编码策略。
#[tauri::command]
pub async fn av_mux_hint(
    video: String,
    audio: String,
    pairing: tools::av_mux::Pairing,
    recursive: bool,
    speed_fit: bool,
    seed: u64,
) -> Result<tools::av_mux::MuxPreview, String> {
    blocking(move || {
        let folders = BTreeMap::from([
            (tools::av_mux::VIDEO.into(), PathBuf::from(video.trim())),
            (tools::av_mux::AUDIO.into(), PathBuf::from(audio.trim())),
        ]);
        tools::av_mux::preview_pairs(
            &ffmpeg::locate().ffprobe,
            &tools::av_mux::AvMuxParams {
                pairing,
                ..Default::default()
            },
            &folders,
            &Settings {
                recursive,
                speed_fit,
                ..Default::default()
            },
            seed,
        )
    })
    .await?
}

/// 停止当前工具运行。
#[tauri::command]
pub fn stop_tool(state: State<'_, AppState>) -> Result<(), String> {
    if let Some(run) = state.tool_run.lock().map_err(|e| e.to_string())?.as_ref() {
        run.stop();
    }
    Ok(())
}

/// 取消一个工作项；返回是否找到。
#[tauri::command]
pub fn cancel_tool_item(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    Ok(state
        .tool_run
        .lock()
        .map_err(|e| e.to_string())?
        .as_ref()
        .is_some_and(|run| run.cancel_item(&id)))
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PreviewProgress {
    percent: f64,
}

/// 工具预览（[`crate::tools::Tool::supports_preview`] 的工具）：第一个选中视频的低清片段经工具处理后
/// 放进预览目录。与流水线预览共用取消令牌（新的预览取消旧的，`cancel_preview` 取消）与进度事件
/// `preview-progress`；结果同 `render_preview`，用完由前端 `release_preview_file` 删除。
#[tauri::command]
pub async fn render_tool_preview(
    app: AppHandle,
    state: State<'_, AppState>,
    spec: ToolPreviewSpec,
) -> Result<PreviewResult, String> {
    let token = CancelToken::new();
    {
        let mut current = state.preview.lock().map_err(|e| e.to_string())?;
        if let Some(old) = current.replace(token.clone()) {
            old.cancel();
        }
    }
    let dir = state.preview_dir.clone();
    blocking(move || {
        let paths = ffmpeg::locate();
        render_tool_preview_impl(&paths, &spec, &dir, &token, |percent| {
            let _ = app.emit("preview-progress", PreviewProgress { percent });
        })
        .map_err(|e| e.to_string())
    })
    .await?
}

/// 是否有工具在运行。
#[tauri::command]
pub fn tool_running(state: State<'_, AppState>) -> Result<bool, String> {
    is_running(&state)
}
