//! Only the two pinned CT-Transformer files can be downloaded or read by this command.
use super::app::get_models_folder;
use super::download::{download_to_partial, DownloadIntegrity, DownloadOutcome};
use super::model_paths::resolve_download_destination;
use crate::error::CommandResult;
use eyre::eyre;
use sha2::{Digest, Sha256};
use std::path::Path;

const REPO: &str = "https://huggingface.co/ranger810/sherpa-onnx-punct-ct-transformer-zh-en-vocab272727-2024-04-12-int8/resolve/5cccf43af83e4fc50d1d55b8410312e87709be70";

struct Asset {
    name: &'static str,
    size: u64,
    hash: &'static str,
}

const WEIGHTS: Asset = Asset {
    name: "model.int8.onnx",
    size: 75_519_198,
    hash: "65a3fb9f5ad7bfb96bf69e0dc4481df97f6ee60513c1d94ce981ba6effd524b1",
};
const VOCAB: Asset = Asset {
    name: "tokens.json",
    size: 4_207_480,
    hash: "c960ab87bccea4aa15cf49a59f71973c2c330b46668048cd8da253749ec71ee3",
};

impl Asset {
    async fn read_verified(&self, path: &Path) -> std::io::Result<Option<Vec<u8>>> {
        match tokio::fs::metadata(path).await {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Ok(meta) if meta.len() != self.size => return Ok(None),
            other => other?,
        };
        let bytes = tokio::fs::read(path).await?;
        Ok((hex::encode(Sha256::digest(&bytes)) == self.hash).then_some(bytes))
    }
}

#[tauri::command]
pub async fn punctuation_asset(app_handle: tauri::AppHandle, vocabulary: bool) -> CommandResult<tauri::ipc::Response> {
    let asset = if vocabulary { VOCAB } else { WEIGHTS };
    let folder = get_models_folder(app_handle.clone())?;
    let path = resolve_download_destination(&folder, &folder.join(format!("ct-transformer-zh-en-{}", asset.name)))?;
    if let Some(bytes) = asset.read_verified(&path).await? {
        return Ok(tauri::ipc::Response::new(bytes));
    }
    let urls = [format!("{REPO}/{}", asset.name)];
    let integrity = DownloadIntegrity {
        size: Some(asset.size),
        sha256: Some(asset.hash.into()),
    };
    match download_to_partial(&app_handle, &urls, &path, &integrity, false).await {
        Ok(DownloadOutcome::Completed) => {
            let bytes = asset
                .read_verified(&path)
                .await?
                .ok_or_else(|| eyre!("Invalid punctuation model"))?;
            Ok(tauri::ipc::Response::new(bytes))
        }
        Ok(DownloadOutcome::Cancelled) => Err(eyre!("Download cancelled").into()),
        Err(error) => Err(eyre!("{error}").into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_returns_verified_bytes() {
        let path = std::env::temp_dir().join(format!("vibe-{}.onnx", uuid::Uuid::new_v4()));
        let asset = Asset {
            name: "test",
            size: 3,
            hash: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
        };
        assert!(asset.read_verified(&path).await.unwrap().is_none());
        for bad in ["ab", "abd"] {
            std::fs::write(&path, bad).unwrap();
            assert!(asset.read_verified(&path).await.unwrap().is_none());
        }
        std::fs::write(&path, "abc").unwrap();
        assert_eq!(asset.read_verified(&path).await.unwrap().unwrap(), b"abc");
        std::fs::remove_file(path).unwrap();
    }
}
