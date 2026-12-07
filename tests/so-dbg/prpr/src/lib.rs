pub mod bin;
pub mod config;
pub mod core;
pub mod dir;
pub mod ext;
pub mod fs;
pub mod info;
pub mod judge;
pub mod parse;
pub mod particle;
pub mod scene;
pub mod task;
pub mod time;
pub mod ui;

#[cfg(feature = "log")]
pub mod log;

#[rustfmt::skip]
#[cfg(closed)]
pub mod inner;

pub use scene::Main;

pub fn build_conf() -> macroquad::window::Conf {
    macroquad::window::Conf {
        window_title: "Phira".to_string(),
        window_width: 973,
        window_height: 608,
        // NING Beat：这里必须保持 high_dpi=false。DPI 感知由 phira-main 的
        // main() 在建窗前声明（Per-Monitor V2），进程不会被系统位图拉伸；
        // miniquad 在此处再调 SetProcessDpiAwareness(UNAWARE) 会因"只能设置一次"
        // 而失败，感知得以保留。若开启 high_dpi，miniquad 会把 dpi_scale 设为
        // 缩放比（如 1.25），macroquad 的 screen_width() 返回逻辑尺寸，而 prpr
        // 所有视口都按 screen_width() 设置——帧缓冲是物理像素，视口却只有
        // 左下 1/1.25 区域，画面不贴合并出现上/右黑边（prpr 桌面端从未适配
        // dpi_scale≠1，Android 上 dpi_scale 本来就是 1）。
        // 保持 false：dpi_scale=1，帧缓冲=客户区物理像素，整体 1:1 清晰渲染。
        high_dpi: false,
        ..Default::default()
    }
}
