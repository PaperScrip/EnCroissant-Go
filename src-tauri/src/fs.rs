use std::{
    fs::create_dir_all,
    io::Cursor,
    path::{Path, PathBuf},
    time::Duration,
};

use log::info;
use reqwest::{header::HeaderMap, Client};
use specta::Type;

#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;

use flate2::read::GzDecoder;
use futures_util::StreamExt;

use crate::error::Error;
use crate::progress::update_progress;
use crate::AppState;

/// HTTP client that verifies TLS with the bundled Mozilla root certificates instead of
/// `rustls-platform-verifier` (reqwest 0.13 default), which panics on Android because it is
/// never initialised with the Android `Context`.
const DEFAULT_USER_AGENT: &str =
    "EnCroissant/0.16.2 (https://github.com/franciscoBSalgueiro/en-croissant)";

pub fn http_client() -> Result<Client, Error> {
    let roots = webpki_root_certs::TLS_SERVER_ROOT_CERTS
        .iter()
        .map(|der| reqwest::Certificate::from_der(der.as_ref()))
        .collect::<Result<Vec<_>, _>>()?;
    Client::builder()
        .tls_certs_only(roots)
        .user_agent(DEFAULT_USER_AGENT)
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(60))
        // HTTP/1.1 only: avoids HTTP/2 GOAWAY / stream reset failures seen from mobile
        // networks behind CDNs such as Cloudflare.
        .http1_only()
        // Don't reuse idle pooled connections that a mobile network may have silently dropped.
        .pool_max_idle_per_host(0)
        .build()
        .map_err(|e| Error::Message(format!("Failed to build HTTP client: {e}")))
}

#[derive(serde::Serialize, Type)]
pub struct HttpResponse {
    pub status: u16,
    pub ok: bool,
    pub body: String,
}

#[tauri::command]
#[specta::specta]
pub async fn http_get(
    url: String,
    headers: Option<Vec<(String, String)>>,
) -> Result<HttpResponse, Error> {
    let client = http_client()?;
    let mut req = client.get(&url);
    if let Some(hdrs) = headers {
        let mut header_map = HeaderMap::new();
        for (k, v) in hdrs {
            if let (Ok(name), Ok(val)) = (
                reqwest::header::HeaderName::from_bytes(k.as_bytes()),
                reqwest::header::HeaderValue::from_str(&v),
            ) {
                header_map.insert(name, val);
            }
        }
        req = req.headers(header_map);
    }
    let res = req
        .send()
        .await
        .map_err(|e| Error::Message(format!("HTTP GET failed for {url}: {e:?}")))?;
    let status = res.status().as_u16();
    let ok = res.status().is_success();
    let body = res
        .text()
        .await
        .map_err(|e| Error::Message(format!("Failed to read response body for {url}: {e:?}")))?;
    Ok(HttpResponse { status, ok, body })
}

#[tauri::command]
#[specta::specta]
pub async fn download_file(
    id: String,
    url: String,
    path: PathBuf,
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    token: Option<String>,
    finalize: Option<bool>,
    total_size: Option<u32>,
) -> Result<(), Error> {
    let finalize = finalize.unwrap_or(true);
    info!("Downloading file from {}", url);
    let client = http_client()?;

    let mut req = client.get(&url);
    // Neural network downloads can be ~100 MB; allow more than the default request timeout.
    let mut req = req.timeout(Duration::from_secs(15 * 60));
    // add Bearer if token is present
    if let Some(token) = token {
        let mut header_map = HeaderMap::new();
        header_map.insert("Authorization", format!("Bearer {token}").parse().unwrap());
        req = req.headers(header_map);
    }
    let res = req.send().await.map_err(|e| {
        Error::Message(format!("Download failed for {url}: {e:?}"))
    })?;
    if !res.status().is_success() {
        return Err(Error::Message(format!(
            "Download failed: HTTP {} {} for {url}",
            res.status().as_u16(),
            res.status().canonical_reason().unwrap_or("")
        )));
    }
    let total_size = if let Some(total_size) = total_size {
        Some(total_size as u64)
    } else {
        res.content_length()
    };

    let mut file: Vec<u8> = Vec::new();
    let mut downloaded: u64 = 0;
    let mut stream = res.bytes_stream();
    let mut last_emit = std::time::Instant::now();
    let mut last_percent: f32 = -1.0;

    crate::progress::update_download_progress(
        &state.progress_state,
        &app,
        id.clone(),
        0.0,
        false,
        0,
        total_size,
    )?;

    while let Some(item) = stream.next().await {
        let chunk = item.map_err(|e| {
            Error::Message(format!("Download failed while reading {url}: {e:?}"))
        })?;
        file.extend_from_slice(&chunk);
        downloaded += chunk.len() as u64;
        let progress = match total_size {
            Some(total) if total > 0 => ((downloaded as f32 / total as f32) * 100.0).min(100.0),
            _ => 0.0,
        };
        // Throttle UI events: at most every ~150 ms, and only when the percentage moved.
        if last_emit.elapsed() >= std::time::Duration::from_millis(150)
            && (progress - last_percent).abs() >= 0.1
        {
            crate::progress::update_download_progress(
                &state.progress_state,
                &app,
                id.clone(),
                progress,
                false,
                downloaded,
                total_size,
            )?;
            last_emit = std::time::Instant::now();
            last_percent = progress;
        }
    }

    crate::progress::update_download_progress(
        &state.progress_state,
        &app,
        id.clone(),
        if total_size.is_some() { 100.0 } else { 0.0 },
        false,
        downloaded,
        total_size.or(Some(downloaded)),
    )?;

    let path = Path::new(&path);

    info!("Downloaded file to {}", path.display());

    match archive_kind(&url) {
        Some(ArchiveKind::Zip) => {
            create_dir_all(path)?;
            unzip_file(path, file).await?;
        }
        Some(ArchiveKind::Tar) => {
            create_dir_all(path)?;
            let mut archive = tar::Archive::new(Cursor::new(file));
            archive.unpack(path)?;
        }
        Some(ArchiveKind::TarGz) => {
            create_dir_all(path)?;
            unpack_tar_gz(path, file)?;
        }
        Some(ArchiveKind::Zst) => {
            if let Some(parent) = path.parent() {
                if !parent.exists() {
                    create_dir_all(parent)?;
                }
            }
            let decoded = zstd::stream::decode_all(Cursor::new(file))?;
            std::fs::write(path, decoded)?;
        }
        None => {
            if let Some(parent) = path.parent() {
                if !parent.exists() {
                    create_dir_all(parent)?;
                }
            }
            std::fs::write(path, file)?;
        }
    }

    if finalize {
        update_progress(&state.progress_state, &app, id, 100.0, true)?;
    }
    // remove_file(&path).await;
    Ok(())
}

fn unpack_tar_gz(path: &Path, file: Vec<u8>) -> Result<(), Error> {
    let decoder = GzDecoder::new(Cursor::new(file));
    let mut archive = tar::Archive::new(decoder);
    archive.unpack(path)?;
    Ok(())
}

#[derive(Debug, PartialEq)]
enum ArchiveKind {
    Zip,
    Tar,
    TarGz,
    Zst,
}

fn archive_kind(url: &str) -> Option<ArchiveKind> {
    let path = url.split(['?', '#']).next().unwrap_or(url);

    if path.ends_with(".tar.gz") {
        Some(ArchiveKind::TarGz)
    } else if path.ends_with(".zip") {
        Some(ArchiveKind::Zip)
    } else if path.ends_with(".tar") {
        Some(ArchiveKind::Tar)
    } else if path.ends_with(".zst") {
        Some(ArchiveKind::Zst)
    } else {
        None
    }
}

pub async fn unzip_file(path: &Path, file: Vec<u8>) -> Result<(), Error> {
    let mut archive = zip::ZipArchive::new(Cursor::new(file))?;
    for i in 0..archive.len() {
        let mut file = archive.by_index(i)?;
        let outpath = path.join(file.mangled_name()?);
        if file.name()?.ends_with('/') {
            info!(
                "File {} extracted to \"{}\"",
                i,
                outpath.as_path().display()
            );
            create_dir_all(&outpath)?;
        } else {
            info!(
                "File {} extracted to \"{}\" ({} bytes)",
                i,
                outpath.as_path().display(),
                file.size()
            );
            if let Some(p) = outpath.parent() {
                if !p.exists() {
                    create_dir_all(p)?;
                }
            }
            let mut outfile = std::fs::File::create(&outpath)?;
            std::io::copy(&mut file, &mut outfile)?;
        }
    }
    Ok(())
}

#[tauri::command]
#[specta::specta]
pub async fn set_file_as_executable(_path: String) -> Result<(), Error> {
    #[cfg(all(unix, not(target_os = "android")))]
    {
        let path = Path::new(&_path);
        let metadata = std::fs::metadata(path)?;
        let mut permissions = metadata.permissions();
        permissions.set_mode(0o755);
        std::fs::set_permissions(path, permissions)?;
    }
    #[cfg(target_os = "android")]
    {
        // Bundled engines in Android nativeLibraryDir are read-only and already executable.
        let path = Path::new(&_path);
        if let Ok(metadata) = std::fs::metadata(path) {
            let mut permissions = metadata.permissions();
            permissions.set_mode(0o755);
            let _ = std::fs::set_permissions(path, permissions);
        }
    }
    Ok(())
}

/// On Android, resolves the app's `nativeLibraryDir` where bundled engines
/// (`libstockfish.so`, `liblc0.so`) are extracted by the package manager.
#[tauri::command]
#[specta::specta]
pub async fn get_bundled_engines_dir() -> Result<Option<String>, Error> {
    #[cfg(target_os = "android")]
    {
        if let Ok(maps) = std::fs::read_to_string("/proc/self/maps") {
            for line in maps.lines() {
                if let Some(path_start) = line.find('/') {
                    let mapped_path = line[path_start..].trim();
                    if mapped_path.ends_with("/liben_croissant_lib.so") {
                        if let Some(parent) = Path::new(mapped_path).parent() {
                            return Ok(Some(parent.to_string_lossy().into_owned()));
                        }
                    }
                }
            }
        }
        Ok(None)
    }
    #[cfg(not(target_os = "android"))]
    {
        Ok(None)
    }
}

/// Size in bytes of a file, or None if it does not exist.
#[tauri::command]
#[specta::specta]
pub async fn get_file_size(path: String) -> Result<Option<f64>, Error> {
    match std::fs::metadata(Path::new(&path)) {
        Ok(metadata) if metadata.is_file() => Ok(Some(metadata.len() as f64)),
        _ => Ok(None),
    }
}

#[tauri::command]
#[specta::specta]
pub async fn file_exists(path: String) -> Result<bool, Error> {
    Ok(Path::new(&path).exists())
}

#[derive(Debug, Type, serde::Serialize)]
pub struct FileMetadata {
    pub last_modified: u32,
}

#[tauri::command]
#[specta::specta]
pub async fn get_file_metadata(path: String) -> Result<FileMetadata, Error> {
    let metadata = std::fs::metadata(path)?;
    let last_modified = metadata
        .modified()?
        .duration_since(std::time::SystemTime::UNIX_EPOCH)?;
    Ok(FileMetadata {
        last_modified: last_modified.as_secs() as u32,
    })
}

/// Percent-decode a URI component (UTF-8).
fn percent_decode(s: &str) -> String {
    let bytes = s.as_bytes();
    let mut out: Vec<u8> = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            let hex = std::str::from_utf8(&bytes[i + 1..i + 3]).ok();
            if let Some(v) = hex.and_then(|h| u8::from_str_radix(h, 16).ok()) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Best-effort human file name for an Android `content://` URI.
pub fn display_name_for_uri(uri: &str) -> String {
    let decoded = percent_decode(uri);
    let last = decoded
        .rsplit(['/', ':'])
        .find(|s| !s.is_empty())
        .unwrap_or("imported.pgn");
    let cleaned: String = last
        .chars()
        .map(|c| if matches!(c, '/' | '\\' | '\0') { '_' } else { c })
        .collect();
    if cleaned.is_empty() {
        "imported.pgn".to_string()
    } else {
        cleaned
    }
}

/// v11: Android's file picker returns `content://` SAF URIs, which `std::fs` cannot open
/// ("No such file or directory (os error 2)"). Copy such a URI through the fs plugin
/// (which resolves content URIs via the Android ContentResolver) into the app cache and
/// return that real POSIX path. Regular paths are returned unchanged.
pub fn resolve_input_path(
    app: &tauri::AppHandle,
    path: &Path,
) -> Result<PathBuf, Error> {
    let s = path.to_string_lossy().to_string();
    if !(s.starts_with("content://") || s.starts_with("file://")) {
        return Ok(path.to_path_buf());
    }
    if let Some(rest) = s.strip_prefix("file://") {
        let p = PathBuf::from(percent_decode(rest));
        if p.exists() {
            return Ok(p);
        }
    }

    use std::str::FromStr;
    use tauri::Manager;
    use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};

    let name = display_name_for_uri(&s);
    let dir = app
        .path()
        .app_cache_dir()
        .or_else(|_| app.path().app_data_dir())
        .map_err(|e| std::io::Error::other(format!("no cache dir: {e}")))?
        .join("imports");
    create_dir_all(&dir)?;
    // Unique prefix so two picks with the same display name never collide.
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let dest = dir.join(format!("{stamp}-{name}"));

    let fp = FilePath::from_str(&s).unwrap_or(FilePath::Path(path.to_path_buf()));
    let mut opts = OpenOptions::new();
    opts.read(true);
    let mut src = app
        .fs()
        .open(fp, opts)
        .map_err(|e| std::io::Error::other(format!("cannot open {s}: {e}")))?;
    let mut dst = std::fs::File::create(&dest)?;
    std::io::copy(&mut src, &mut dst)?;
    info!("Copied {} to {}", s, dest.display());
    Ok(dest)
}

#[cfg(test)]
mod http_client_tests {
    use super::*;

    /// Live check that the shared client can reach Chess.com (Cloudflare) and read JSON.
    #[tokio::test]
    async fn chess_com_archives_and_months_return_json() {
        let client = http_client().expect("client builds");
        let urls = [
            "https://api.chess.com/pub/player/flat_paper/games/archives",
            "https://api.chess.com/pub/player/flat_paper/games/2026/08",
            "https://api.chess.com/pub/player/flat_paper/games/2026/09",
            "https://api.chess.com/pub/player/flat_paper/games/2026/10",
        ];
        for url in urls {
            let res = client
                .get(url)
                .send()
                .await
                .unwrap_or_else(|e| panic!("request failed for {url}: {e:?}"));
            let status = res.status();
            let version = format!("{:?}", res.version());
            let body = res.text().await.expect("body");
            let json: serde_json::Value = serde_json::from_str(&body).expect("valid JSON");
            let count = json
                .get("archives")
                .or_else(|| json.get("games"))
                .and_then(|v| v.as_array())
                .map(|a| a.len())
                .unwrap_or(0);
            println!("{url} -> {status} {version} items={count}");
            assert!(status.is_success(), "{url} returned {status}");
            assert!(count > 0, "{url} returned no items");
        }
    }
}

/// Lists regular file names inside a directory (sorted), returning an empty list if missing.
#[tauri::command]
#[specta::specta]
pub async fn list_dir_files(dir: PathBuf) -> Result<Vec<String>, Error> {
    let entries = match std::fs::read_dir(&dir) {
        Ok(rd) => rd,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.into()),
    };
    let mut names = Vec::new();
    for entry in entries.flatten() {
        if let Ok(ft) = entry.file_type() {
            if ft.is_file() {
                if let Some(name) = entry.file_name().to_str() {
                    names.push(name.to_string());
                }
            }
        }
    }
    names.sort();
    Ok(names)
}

/// Streams a user-picked local file (including Android `content://` SAF URIs) into `target_dir`
/// without loading the whole file into WebView/JS memory. Uses a temporary file + atomic rename.
#[tauri::command]
#[specta::specta]
pub async fn import_local_file_to_dir(
    source_path: String,
    target_dir: PathBuf,
    target_file_name: Option<String>,
    executable: Option<bool>,
    app: tauri::AppHandle,
) -> Result<String, Error> {
    let source_trimmed = source_path.trim().to_string();
    if source_trimmed.is_empty() {
        return Err(Error::Message("未选择任何文件".into()));
    }

    create_dir_all(&target_dir)?;

    let raw_name = target_file_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| {
            if source_trimmed.starts_with("content://") || source_trimmed.starts_with("file://") {
                display_name_for_uri(&source_trimmed)
            } else {
                Path::new(&source_trimmed)
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .filter(|s| !s.is_empty())
                    .unwrap_or_else(|| display_name_for_uri(&source_trimmed))
            }
        });

    let sanitized: String = raw_name
        .chars()
        .map(|c| if matches!(c, '/' | '\\' | '\0') { '_' } else { c })
        .collect();
    let final_name = if sanitized.is_empty() || sanitized == "." || sanitized == ".." {
        format!(
            "imported-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0)
        )
    } else {
        sanitized
    };

    let dest = target_dir.join(&final_name);

    // If source is already the destination POSIX path, just apply executable bit if requested.
    if !source_trimmed.starts_with("content://") && !source_trimmed.starts_with("file://") {
        let src_p = PathBuf::from(&source_trimmed);
        if src_p == dest {
            #[cfg(unix)]
            if executable.unwrap_or(false) {
                let mut perms = std::fs::metadata(&dest)?.permissions();
                perms.set_mode(0o755);
                std::fs::set_permissions(&dest, perms)?;
            }
            return Ok(dest.to_string_lossy().into_owned());
        }
    }

    let make_exec = executable.unwrap_or(false);
    let app_clone = app.clone();
    let dest_clone = dest.clone();

    let copied = tauri::async_runtime::spawn_blocking(move || -> Result<PathBuf, Error> {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let tmp_path = target_dir.join(format!(".import-{stamp}.tmp"));

        let copy_res: Result<(), Error> = (|| {
            let mut dst_file = std::fs::File::create(&tmp_path).map_err(|e| {
                Error::Message(format!("无法创建目标文件 ({}): {e}", dest_clone.display()))
            })?;

            if source_trimmed.starts_with("content://") || source_trimmed.starts_with("file://") {
                use std::str::FromStr;
                use tauri_plugin_fs::{FilePath, FsExt, OpenOptions};

                let fp = FilePath::from_str(&source_trimmed)
                    .unwrap_or_else(|_| FilePath::Path(PathBuf::from(&source_trimmed)));
                let mut opts = OpenOptions::new();
                opts.read(true);
                let mut src_file = app_clone.fs().open(fp, opts).map_err(|e| {
                    Error::Message(format!("无法读取所选文件（系统授权或路径无效）: {e}"))
                })?;
                std::io::copy(&mut src_file, &mut dst_file)
                    .map_err(|e| Error::Message(format!("导入复制失败（请检查存储空间）: {e}")))?;
            } else {
                let mut src_file = std::fs::File::open(&source_trimmed)
                    .map_err(|e| Error::Message(format!("无法打开源文件: {e}")))?;
                std::io::copy(&mut src_file, &mut dst_file)
                    .map_err(|e| Error::Message(format!("导入复制失败（请检查存储空间）: {e}")))?;
            }

            dst_file.sync_all().ok();
            Ok(())
        })();

        if let Err(err) = copy_res {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(err);
        }

        if let Err(e) = std::fs::rename(&tmp_path, &dest_clone) {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(Error::Message(format!("保存导入文件失败: {e}")));
        }

        #[cfg(unix)]
        if make_exec {
            if let Ok(meta) = std::fs::metadata(&dest_clone) {
                let mut perms = meta.permissions();
                perms.set_mode(0o755);
                let _ = std::fs::set_permissions(&dest_clone, perms);
            }
        }

        info!("Stream-imported {} -> {}", source_trimmed, dest_clone.display());
        Ok(dest_clone)
    })
    .await
    .map_err(|e| Error::Message(format!("后台导入任务中断: {e}")))??;

    Ok(copied.to_string_lossy().into_owned())
}
