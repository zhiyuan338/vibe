use std::env;
use std::path::{Path, PathBuf};

fn main() {
    let manifest_dir = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    let root = manifest_dir.parent().and_then(Path::parent).unwrap();
    let include_dir = root.join("libs/include");
    println!("cargo:rerun-if-env-changed=VIBE_GGML_IMPORT_DIR");
    println!("cargo:rustc-check-cfg=cfg(ggml_dynamic)");
    let imports = env::var_os("VIBE_GGML_IMPORT_DIR").map(PathBuf::from);
    let dynamic = imports.is_some();
    let lib_dir = imports.unwrap_or_else(|| root.join("libs/lib"));
    if dynamic {
        assert!(
            env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows")
                && env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("msvc")
                && lib_dir.is_absolute(),
            "VIBE_GGML_IMPORT_DIR requires Windows MSVC and an absolute path"
        );
        for lib in ["ggml.lib", "ggml-base.lib"] {
            assert!(lib_dir.join(lib).is_file(), "missing {lib} in {}", lib_dir.display());
        }
    }
    let wrapper = manifest_dir.join("wrapper.h");

    for path in [&wrapper, &include_dir, &lib_dir] {
        println!("cargo:rerun-if-changed={}", path.display());
    }
    if !include_dir.join("ggml.h").exists() {
        panic!("missing native headers; run `chore fetch-headers`");
    }
    if !lib_dir.exists() {
        panic!("missing native libraries; run `chore fetch-libs`");
    }

    let mut bindings = bindgen::Builder::default()
        .header(wrapper.to_string_lossy())
        .clang_arg(format!("-I{}", include_dir.display()))
        .allowlist_function("(ggml|gguf)_.*")
        .allowlist_type("(ggml|gguf)_.*")
        .allowlist_var("(GGML|GGUF)_.*")
        .generate_comments(false)
        .derive_default(true);
    if dynamic {
        bindings = bindings.blocklist_function("^ggml_backend_load_all$");
    }
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        if let Ok(output) = std::process::Command::new("xcrun").args(["--show-sdk-path"]).output() {
            let sdk = String::from_utf8_lossy(&output.stdout).trim().to_owned();
            if output.status.success() && !sdk.is_empty() {
                bindings = bindings.clang_arg("-isysroot").clang_arg(sdk);
            }
        }
    }
    bindings
        .generate()
        .expect("failed to generate GGML bindings")
        .write_to_file(PathBuf::from(env::var("OUT_DIR").unwrap()).join("bindings.rs"))
        .expect("failed to write bindings");

    println!("cargo:include={}", include_dir.display());
    println!("cargo:rustc-link-search=native={}", lib_dir.display());
    if dynamic {
        println!("cargo:rustc-cfg=ggml_dynamic");
        println!("cargo:rustc-link-lib=dylib=ggml");
        println!("cargo:rustc-link-lib=dylib=ggml-base");
        return;
    }
    for lib in ["ggml", "ggml-base"] {
        println!("cargo:rustc-link-lib=static={lib}");
    }
    // x86_64 carries three CPU backends, AVX2, AVX and SSE4.2, chosen at startup (see cpu_variant.rs).
    if x86_variants() {
        for lib in ["ggml-cpu-hsw", "ggml-cpu-x64", "ggml-cpu-sse"] {
            println!("cargo:rustc-link-lib=static={lib}");
        }
    } else {
        println!("cargo:rustc-link-lib=static=ggml-cpu");
    }
    link_platform();
}

fn x86_variants() -> bool {
    env::var("CARGO_CFG_TARGET_ARCH").as_deref() == Ok("x86_64")
        && matches!(
            env::var("CARGO_CFG_TARGET_OS").as_deref(),
            Ok("linux") | Ok("windows") | Ok("macos")
        )
}

fn link_platform() {
    match env::var("CARGO_CFG_TARGET_OS").as_deref() {
        Ok("macos") => {
            // Intel Macs get no Metal backend (libs.chore): the libs are built without
            // it, so there is no GPU device there and everything runs on the CPU.
            let metal = env::var("CARGO_CFG_TARGET_ARCH").as_deref() != Ok("x86_64");
            if metal {
                println!("cargo:rustc-link-lib=static=ggml-metal");
            }
            println!("cargo:rustc-link-lib=static=ggml-blas");
            for framework in ["Accelerate", "Foundation", "CoreGraphics"] {
                println!("cargo:rustc-link-lib=framework={framework}");
            }
            if metal {
                for framework in ["Metal", "MetalKit"] {
                    println!("cargo:rustc-link-lib=framework={framework}");
                }
            }
            println!("cargo:rustc-link-lib=c++");
        }
        // The Vulkan loader is opened at runtime (libs/patches/0003), so nothing links
        // against it: a machine without one starts vibe-server and runs on the CPU.
        Ok("linux") => {
            println!("cargo:rustc-link-lib=static=ggml-vulkan");
            for lib in ["stdc++", "m", "pthread", "gomp", "dl"] {
                println!("cargo:rustc-link-lib={lib}");
            }
        }
        Ok("windows") => {
            println!("cargo:rustc-link-lib=static=ggml-vulkan");
            // The static CPU backend queries the processor name via RegOpenKeyExA.
            println!("cargo:rustc-link-lib=advapi32");
            if env::var("CARGO_CFG_TARGET_ENV").as_deref() == Ok("gnu") {
                for lib in ["stdc++", "gomp", "winpthread"] {
                    println!("cargo:rustc-link-lib=static={lib}");
                }
                println!("cargo:rustc-link-lib=m");
            }
        }
        other => panic!("unsupported target OS: {other:?}"),
    }
}
