//! Unsafe, generated bindings for the pinned GGML runtime.
//!
//! Safe crates should wrap this API rather than exposing its pointers directly.

#![allow(non_camel_case_types, non_snake_case, non_upper_case_globals, dead_code, improper_ctypes)]

include!(concat!(env!("OUT_DIR"), "/bindings.rs"));

#[cfg(all(target_arch = "x86_64", not(ggml_dynamic)))]
mod cpu_variant;

/// Load the packaged backends once, even if multiple model types start together.
/// Restrict plugin discovery to the server directory, excluding the working directory.
///
/// # Safety
/// As with the native API, callers must not mutate the registry during discovery.
#[cfg(ggml_dynamic)]
pub unsafe fn ggml_backend_load_all() {
    static LOAD: std::sync::Once = std::sync::Once::new();
    LOAD.call_once(|| {
        let exe = std::env::current_exe().expect("cannot locate vibe-server");
        let dir = exe.parent().unwrap().to_str().expect("invalid backend directory");
        let path = std::ffi::CString::new(dir).unwrap();
        unsafe { ggml_backend_load_all_from_path(path.as_ptr()) };
    });
}
