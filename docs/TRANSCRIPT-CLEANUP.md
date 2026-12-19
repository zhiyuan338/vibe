# Punctuation and transcript cleanup

Drop an audio or video file into the desktop app. You can keep your current speech recognition model. Both actions are also available on a saved transcript.

## Local punctuation

Choose **Add punctuation** in the transcript toolbar. Compare the two columns, then copy the preview or choose **Replace transcript**. This step only inserts punctuation. It keeps existing marks, segment times and speaker labels. Review names, abbreviations and mixed-language passages, where predictions can be less reliable.

For new files, turn on **Settings → Transcription → Add punctuation before saving and exporting**. This opt-in step runs once per completed file, before the project and automatic exports are written. It supports Chinese and English, including the automatic language setting. With automatic detection, other Latin-script languages may be interpreted as English. Leave the switch off for those files. If the model is unavailable, the original transcript is kept and a warning appears.

The first use downloads about 80 MB from [Hugging Face](https://huggingface.co/ranger810/sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8/tree/5cccf43af83e4fc50d1d55b8410312e87709be70). The desktop app checks both files against pinned SHA-256 hashes. ONNX Runtime runs on the device in a worker. Once cached, punctuation works offline. No audio or text is sent for punctuation.

To prepare an offline machine, copy the following files from that revision to Vibe's models folder under the names shown.

| Hugging Face file | Local filename                         |
| ----------------- | -------------------------------------- |
| `model.int8.onnx` | `ct-transformer-zh-en-model.int8.onnx` |
| `tokens.json`     | `ct-transformer-zh-en-tokens.json`     |

## AI cleanup

1. In **Settings → AI**, configure Ollama, an OpenAI-compatible endpoint, or Claude. Test the connection. Summary and dictation can stay off.
2. Check the destination on **AI cleanup**. One click sends numbered transcript text to that service with instructions to remove filler and correct obvious recognition errors. Audio, filenames, timestamps and speaker metadata are omitted. Names and sensitive details spoken in the recording are part of the text. Use a local service for private transcripts.
3. Review the changes. **Copy** leaves the project untouched. **Replace transcript** updates the current project. Export again to refresh previously written files. Segment times and speakers stay intact. Changed lines lose word timings when they can no longer be aligned.

Long transcripts are sent in batches. Cancellation, missing lines, reordered IDs and invalid responses leave the original intact. A valid response can still contain mistakes. Check names, dates and amounts before applying it.

### Local Qwen example

The desktop cleanup action also works with [Qwen3-4B-Instruct-2507 Q4_K_M](https://huggingface.co/unsloth/Qwen3-4B-Instruct-2507-GGUF) served by [llama.cpp](https://github.com/ggml-org/llama.cpp/releases/tag/b13494). With the model and a private file containing your local API key in the current directory, start the server using this command.

```sh
llama-server -m Qwen3-4B-Instruct-2507-Q4_K_M.gguf --alias Qwen3-4B-Instruct-2507 --host 127.0.0.1 --port 46917 --api-key-file local.key --no-webui --no-slots --temp 0.1 -c 8192 -np 1
```

In Vibe, choose the OpenAI-compatible connection, set the base URL to `http://127.0.0.1:46917/v1`, enter the same local key and model alias, and set the context to 8192. The desktop app sends requests to that loopback address. Stop the server when you finish.

On Windows with an NVIDIA GPU, use the CUDA build of llama.cpp with its matching runtime and append `--device CUDA0 -ngl all --sleep-idle-seconds 180` to the command. This requests GPU offload for all layers and frees the model after three idle minutes. If the model does not fit alongside Whisper, reduce the number of GPU layers or use the CPU build. For Whisper, see the [Windows CUDA build and smoke test](../server/docs/BUILDING.md#optional-nvidia-cuda-bundle-on-windows-x64). Keep the two servers in separate directories so each loads its own GGML libraries.

## 中文使用说明

将音频或视频拖进桌面版。转写完成后，点 **本地加标点** 可预览、复制或替换原稿。批量处理时，在 **设置 → 转录** 打开 **保存和导出前自动加标点**。首次使用约需下载 80 MB，之后可离线使用。已安装的 Whisper 模型可以继续使用。

在 **设置 → AI** 配置模型和服务。核对 **AI 清洗** 按钮显示的目标地址后，点击即可发送带编号的文本。录音、文件名和时间戳不会随请求发送。清洗结果与原稿并排显示，点 **替换原稿** 后才会写回项目。已导出的文件需要重新导出。

Windows 上可用 [CUDA 版转写服务](../server/docs/BUILDING.md#optional-nvidia-cuda-bundle-on-windows-x64) 运行 Whisper。千问使用单独目录中的 CUDA 版 llama.cpp，在上面的命令末尾加 `--device CUDA0 -ngl all --sleep-idle-seconds 180`。千问闲置三分钟后释放模型，下次清洗时自动加载。标点模型仍在本机 CPU 上运行。
