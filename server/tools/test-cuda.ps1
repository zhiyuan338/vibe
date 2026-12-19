#requires -Version 7.0
# Use a short, non-silent speech fixture. Verify actual inference and CPU fallback.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Model,
    [Parameter(Mandatory)][string]$Audio,
    [string]$Server = "$PSScriptRoot\..\target\windows-cuda\vibe-server.exe"
)

$ErrorActionPreference = 'Stop'
$devices = & $Server devices | ConvertFrom-Json
if ($LASTEXITCODE -or !($devices | Where-Object { $_.name -eq 'CUDA0' -and $_.index -eq 0 })) {
    throw 'CUDA0 must be the first GPU in this bundle'
}

$priorLog = $env:RUST_LOG
$trace = New-TemporaryFile
try {
    $env:RUST_LOG = 'info'
    foreach ($mode in 'CUDA0', 'CPU') {
        [string[]]$options = if ($mode -eq 'CUDA0') { '--gpu-device', '0' } else { '--no-gpu' }
        $transcript = & $Server -v transcribe $Model $Audio @options 2> $trace.FullName
        if ($LASTEXITCODE -or !($transcript -match '\S')) { throw "$mode transcription failed" }
        $log = Get-Content -LiteralPath $trace.FullName -Raw
        if ($log -notmatch 'transcription finished' -or $log -notmatch 'loaded CPU backend') {
            throw "$mode did not finish with the packaged runtime"
        }
        $usedCuda = $log -match 'using GPU backend name="CUDA0"'
        if ($usedCuda -ne ($mode -eq 'CUDA0')) { throw "Unexpected backend for $mode" }
        if (([regex]::Matches($log, 'loaded CPU backend')).Count -ne 1) {
            throw 'GGML registry was initialized more than once'
        }
        Write-Output "$mode transcription passed"
    }
} finally {
    $env:RUST_LOG = $priorLog
    Remove-Item -LiteralPath $trace.FullName
}
