fn main() {
    // 应用内下载 FFmpeg 时按 Rust 目标三元组匹配清单里的平台（ffmpeg/manifest.rs）
    println!(
        "cargo:rustc-env=CLIPRECIPE_TARGET={}",
        std::env::var("TARGET").unwrap_or_default()
    );
    // Windows 安装程序的脚本，tauri.conf.json 的 installerHooks 指向它
    kit_installer::write(
        "gen/installer.nsh",
        kit_installer::Warning {
            zh: "正在处理视频的话，请点「取消」，等处理完再安装。",
            en: "If it is processing videos, click Cancel and run this installer again when it is done.",
        },
    )
    .expect("写不了安装脚本 gen/installer.nsh");
    tauri_build::build()
}
