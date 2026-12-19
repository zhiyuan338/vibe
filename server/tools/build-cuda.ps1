#requires -Version 7.0
# Run in an x64 MSVC developer shell with the pinned GGML headers checked out.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$GgmlDir,
    [Parameter(Mandatory)][string]$CudaRuntimeDir,
    [Parameter(Mandatory)][string]$Ffmpeg
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$imports = Join-Path $root 'target/cuda-imports'
$bundle = Join-Path $root 'target/windows-cuda'
$ggml = (Resolve-Path -LiteralPath $GgmlDir).Path
$runtime = (Resolve-Path -LiteralPath $CudaRuntimeDir).Path
New-Item -ItemType Directory -Force -Path $imports, $bundle | Out-Null

# Release archives ship DLLs without MSVC import libraries.
foreach ($name in 'ggml', 'ggml-base') {
    $dump = & dumpbin.exe /nologo /exports "$ggml\$name.dll"
    if ($LASTEXITCODE) { throw "Could not inspect $name.dll" }
    $exports = foreach ($line in $dump) {
        if ($line -match '^\s+\d+\s+[A-F0-9]+\s+[A-F0-9]+\s+((?:ggml|gguf)_\w+)\s*$') {
            $Matches[1]
        }
    }
    if (!$exports) { throw "Missing GGML exports in $name.dll" }
    @("LIBRARY $name.dll", 'EXPORTS') + $exports | Set-Content "$imports\$name.def" -Encoding ascii
    & lib.exe /nologo /machine:x64 "/def:$imports\$name.def" "/out:$imports\$name.lib"
    if ($LASTEXITCODE) { throw "Failed to create $name.lib" }
}

$previous = $env:VIBE_GGML_IMPORT_DIR
try {
    $env:VIBE_GGML_IMPORT_DIR = $imports
    & cargo build --manifest-path "$root\Cargo.toml" --locked --release -p vibe-server --target-dir "$root\target"
    if ($LASTEXITCODE) { throw 'vibe-server build failed' }
} finally {
    $env:VIBE_GGML_IMPORT_DIR = $previous
}

Copy-Item -LiteralPath "$root\target\release\vibe-server.exe" -Destination $bundle
Copy-Item -LiteralPath $Ffmpeg -Destination "$bundle\ffmpeg.exe"
foreach ($file in 'ggml.dll', 'ggml-base.dll', 'ggml-cuda.dll', 'libomp.dll', 'LICENSE-LLVM-OpenMP') {
    Copy-Item -LiteralPath "$ggml\$file" -Destination $bundle
}
$cpu = Get-ChildItem -LiteralPath $ggml -Filter 'ggml-cpu-*.dll' -File
if (!$cpu) { throw 'Missing GGML CPU backends' }
$cpu | Copy-Item -Destination $bundle
foreach ($file in 'cublas64_13.dll', 'cublasLt64_13.dll', 'cudart64_13.dll') {
    Copy-Item -LiteralPath "$runtime\$file" -Destination $bundle
}
Write-Output "Built $bundle\vibe-server.exe"
