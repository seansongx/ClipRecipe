//! 集成测试：`tool.remove-silence` 静音移除——移除模式输出里不再有静音、时长 = 有声部分；保留边距；
//! 加速模式静音按倍率变短；音视频始终等长；没有音频的源明确失败。

mod common;
mod tool_support;

use std::path::{Path, PathBuf};

use cliprecipe_lib::ffmpeg::{CancelToken, FfmpegPaths};
use cliprecipe_lib::jobs::{JobEvent, TaskState};
use cliprecipe_lib::preview::PreviewDir;
use cliprecipe_lib::tools::analysis::{run_analysis, Interval, SilenceDetect};
use cliprecipe_lib::tools::remove_silence::{
    analyze_silence, render_silence_sample, RemoveSilenceParams, SilenceSample,
};
use common::*;
use serde_json::{json, Value};
use tool_support::*;

fn run(dir: &TempDir, input: &Path, params: Value) -> PathBuf {
    let paths = ffmpeg_paths();
    let out = dir.join("out");
    let (summary, c) = run_tool(
        tool_config(&paths, &out, &dir.join("tmp")),
        registered("tool.remove-silence", params),
        &[video_task("t1", input)],
    );
    assert_eq!(summary.done, 1, "{:#?}", c.snapshot());
    let outputs = done_outputs(&c, "t1");
    assert_eq!(outputs.len(), 1);
    assert!(all_files(&dir.join("tmp")).is_empty(), "临时文件已清理");
    outputs[0].clone()
}

fn silences(paths: &FfmpegPaths, file: &Path, min_duration: f64) -> Vec<Interval> {
    let info = probe(paths, file);
    run_analysis(
        &paths.ffmpeg,
        file,
        &info,
        &SilenceDetect {
            noise_db: -30.0,
            min_duration,
        },
        &CancelToken::new(),
        |_| {},
    )
    .unwrap()
}

/// 6 秒：0～2 秒有声、2～4 秒静音、4～6 秒有声。
fn speech_with_gap(paths: &FfmpegPaths, out: &Path) {
    make_lavfi(
        paths,
        out,
        "testsrc2=s=320x240:r=25:d=6",
        Some("aevalsrc='if(between(t,2,4),0,0.5*sin(440*2*PI*t))':d=6:s=48000"),
        &[],
    );
}

fn assert_av(paths: &FfmpegPaths, file: &Path, expected: f64) {
    let s = streams(paths, file);
    assert_close(s.video, expected, 0.06, "视频时长");
    let audio = s.audio.expect("应有音频");
    assert_close(audio, expected, 0.06, "音频时长");
    assert_close(audio, s.video, 0.06, "音视频等长");
}

#[test]
fn silence_is_removed() {
    let paths = ffmpeg_paths();
    let dir = TempDir::new("silence-remove");
    let input = dir.join("src/talk.mp4");
    speech_with_gap(&paths, &input);
    assert_eq!(silences(&paths, &input, 0.5).len(), 1, "测试素材有一段静音");
    let output = run(&dir, &input, json!({"paddingSeconds": 0}));
    assert_av(&paths, &output, 4.0);
    let left = silences(&paths, &output, 0.2);
    assert!(left.is_empty(), "输出里不应再有静音：{left:?}");
}

#[test]
fn padding_keeps_a_little_silence_around_speech() {
    let paths = ffmpeg_paths();
    let dir = TempDir::new("silence-padding");
    let input = dir.join("talk.mp4");
    speech_with_gap(&paths, &input);
    let output = run(&dir, &input, json!({"paddingSeconds": 0.25}));
    // 2 秒静音两端各留 0.25 秒：只去掉 1.5 秒
    assert_av(&paths, &output, 4.5);
    let left = silences(&paths, &output, 0.2);
    assert_eq!(left.len(), 1, "{left:?}");
    assert_close(left[0].duration(), 0.5, 0.08, "保留的静音");
    assert_close(left[0].start, 2.0, 0.08, "保留的静音位置");
}

#[test]
fn silence_is_sped_up() {
    let paths = ffmpeg_paths();
    let dir = TempDir::new("silence-speed");
    let input = dir.join("talk.mp4");
    speech_with_gap(&paths, &input);
    let output = run(
        &dir,
        &input,
        json!({"mode": "speed", "speed": 4, "paddingSeconds": 0}),
    );
    // 2 秒静音 4 倍速 → 0.5 秒
    assert_av(&paths, &output, 4.5);
    let s = streams(&paths, &output);
    assert_close(s.fps, 25.0, 0.01, "加速后帧率回到源帧率");
    let left = silences(&paths, &output, 0.2);
    assert_eq!(left.len(), 1, "{left:?}");
    assert_close(left[0].duration(), 0.5, 0.08, "加速后的静音");
    assert!(silences(&paths, &output, 0.8).is_empty(), "长静音已被压短");
}

#[test]
fn source_without_audio_fails_clearly() {
    let paths = ffmpeg_paths();
    let dir = TempDir::new("silence-mute");
    let input = dir.join("mute.mp4");
    make_lavfi(&paths, &input, "testsrc2=s=160x120:r=25:d=1", None, &[]);
    let out = dir.join("out");
    let (summary, c) = run_tool(
        tool_config(&paths, &out, &dir.join("tmp")),
        registered("tool.remove-silence", json!({})),
        &[video_task("t1", &input)],
    );
    assert_eq!(summary.failed, 1);
    assert!(matches!(
        c.final_state("t1"),
        Some(JobEvent::TaskState { state: TaskState::Failed, error: Some(ref e), .. }) if e.contains("没有音轨")
    ));
    assert!(all_files(&out).is_empty());
    assert!(all_files(&dir.join("tmp")).is_empty());
}

/// 解码指定窗口，按向上的过零点测量主频，核对接缝左右两段声音的顺序。
fn frequency(paths: &FfmpegPaths, path: &Path, start: f64) -> f64 {
    let out = cliprecipe_lib::ffmpeg::command(&paths.ffmpeg)
        .args(["-v", "error", "-i"])
        .arg(path)
        .args([
            "-af",
            &format!("aresample=16000,atrim=start={start}:duration=0.5"),
            "-map",
            "0:a:0",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-f",
            "s16le",
            "-",
        ])
        .output()
        .unwrap();
    assert!(out.status.success());
    let samples: Vec<_> = out
        .stdout
        .chunks_exact(2)
        .map(|s| i16::from_le_bytes([s[0], s[1]]))
        .collect();
    assert!(
        samples.len() > 7900,
        "{} @ {start}s: {} samples",
        path.display(),
        samples.len()
    );
    samples.windows(2).filter(|s| s[0] <= 0 && s[1] > 0).count() as f64 * 16000.0
        / samples.len() as f64
}

#[test]
fn analysis_explains_empty_cases_and_honors_cancellation() {
    let paths = ffmpeg_paths();
    let dir = TempDir::new("silence-analysis");
    let input = dir.join("clip.mp4");
    let params = RemoveSilenceParams::default();
    let token = CancelToken::new();
    let check = || analyze_silence(&paths, &input, &params, &token);
    make_lavfi(&paths, &input, "color=s=160x120:r=25:d=2", None, &[]);
    assert!(check().err().unwrap().contains("没有音轨"));
    make_lavfi(
        &paths,
        &input,
        "color=s=160x120:r=25:d=2",
        Some("anullsrc=r=48000:d=2"),
        &[],
    );
    assert!(check().err().unwrap().contains("没有剩余内容"));
    make_lavfi(
        &paths,
        &input,
        "color=s=160x120:r=25:d=2",
        Some("sine=duration=2"),
        &[],
    );
    let report = check().unwrap();
    assert!(report.intervals.is_empty());
    assert_eq!(report.duration, report.output_duration);
    token.cancel();
    assert!(check().is_err());
}

#[test]
fn audition_and_export_share_cuts_and_keep_both_voices() {
    let paths = ffmpeg_paths();
    let dir = TempDir::new("silence-audition");
    let input = dir.join("two-tones.mp4");
    make_lavfi(&paths, &input, "testsrc2=s=160x120:r=25:d=6",
        Some("aevalsrc='if(lt(t,2),0.4*sin(440*2*PI*t),if(lt(t,4),0,0.4*sin(880*2*PI*t)))':d=6:s=48000"), &[]);
    let preview = PreviewDir::under(dir.path(), 1);
    let token = CancelToken::new();
    for (mode, speed, saved) in [("remove", 0.0, 1.6), ("speed", 4.0, 1.2)] {
        let json = json!({"mode": mode, "speed": 4, "paddingSeconds": 0.2});
        let params: RemoveSilenceParams = serde_json::from_value(json.clone()).unwrap();
        let report = analyze_silence(&paths, &input, &params, &token).unwrap();
        assert_eq!(report.intervals, [Interval::new(2.2, 3.8)]);
        assert_close(
            report.duration - report.output_duration,
            saved,
            0.001,
            "预计节省",
        );
        let export = run(&dir, &input, json);
        assert_av(&paths, &export, report.output_duration);
        for (rate, removed, reference) in [(1.0, 0.0, &input), (speed, saved, &export)] {
            let sample = SilenceSample {
                from: 0.7,
                start: 2.2,
                end: 3.8,
                to: 5.3,
                speed: rate,
            };
            let file = PathBuf::from(
                render_silence_sample(&paths, &input, &sample, &preview, &token).unwrap(),
            );
            assert_close(
                probe(&paths, &file).duration,
                4.6 - removed,
                0.06,
                "试听时长",
            );
            for (t, hz) in [(0.2, 440.0), (3.8 - removed, 880.0)] {
                assert_close(frequency(&paths, &file, t), hz, 5.0, "试听音频");
                assert_close(
                    frequency(&paths, reference, t + 0.7),
                    hz,
                    5.0,
                    "原片或导出音频",
                );
            }
            preview.release(&file).unwrap();
        }
    }
}
