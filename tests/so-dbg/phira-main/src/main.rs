#![cfg_attr(all(not(debug_assertions), target_os = "windows"), windows_subsystem = "windows")]

#[cfg(target_os = "windows")]
fn enable_dpi_awareness() {
    use std::ffi::c_void;

    // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2
    const CTX_PER_MONITOR_V2: isize = -4;

    #[link(name = "user32")]
    extern "system" {
        fn GetModuleHandleW(name: *const u16) -> *mut c_void;
        fn GetProcAddress(module: *mut c_void, name: *const i8) -> *mut c_void;
    }

    type SetCtxFn = extern "system" fn(isize) -> i32;
    type SetShcoreFn = extern "system" fn(i32, i32) -> i32;
    type SetLegacyFn = extern "system" fn() -> i32;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    unsafe {
        let user32 = GetModuleHandleW(wide("user32.dll").as_ptr());
        if user32.is_null() {
            return;
        }
        // 优先 per-monitor v2（Win10 1703+），逐级回退。
        let name = b"SetProcessDpiAwarenessContext\0";
        let p = GetProcAddress(user32, name.as_ptr() as *const i8);
        if !p.is_null() {
            let f: SetCtxFn = std::mem::transmute(p);
            if f(CTX_PER_MONITOR_V2) != 0 {
                return;
            }
        }
        let shcore = GetModuleHandleW(wide("shcore.dll").as_ptr());
        if !shcore.is_null() {
            let name = b"SetProcessDpiAwareness\0";
            let p = GetProcAddress(shcore, name.as_ptr() as *const i8);
            if !p.is_null() {
                let f: SetShcoreFn = std::mem::transmute(p);
                // 2 = PROCESS_PER_MONITOR_DPI_AWARE
                if f(2, 0) != 0 {
                    return;
                }
            }
        }
        let name = b"SetProcessDPIAware\0";
        let p = GetProcAddress(user32, name.as_ptr() as *const i8);
        if !p.is_null() {
            let f: SetLegacyFn = std::mem::transmute(p);
            let _ = f();
        }
    }
}

fn main() {
    // 必须在创建任何窗口前声明 DPI 感知：否则进程按 DPI 不感知运行，
    // 系统会按系统缩放（125% 等）对游戏窗口做位图拉伸 —— 画面变大变糊、
    // 判定键被切掉一半，且与宿主客户区坐标对不上。
    #[cfg(target_os = "windows")]
    enable_dpi_awareness();

    // Deeplink support
    for arg in std::env::args().skip(1) {
        let arg = arg.trim().to_owned();
        if arg.contains("://") {
            phira::deeplink::set_deeplink(arg);
            break;
        }
    }
    phira::quad_main();
}
