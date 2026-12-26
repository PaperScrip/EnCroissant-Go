
from pathlib import Path
import os
os.chdir('/workspace/en-croissant-android/src-tauri')

p = Path('src/fs.rs')
s = p.read_text()
if 'pub async fn get_file_size' not in s:
    s = s.replace('''#[tauri::command]
#[specta::specta]
pub async fn file_exists(path: String) -> Result<bool, Error> {''', '''/// Size in bytes of a file, or None if it does not exist.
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
pub async fn file_exists(path: String) -> Result<bool, Error> {''', 1)

old = '''    let mut file: Vec<u8> = Vec::new();
    let mut downloaded: u64 = 0;
    let mut stream = res.bytes_stream();

    while let Some(item) = stream.next().await {
        let chunk = item?;
        file.extend_from_slice(&chunk);
        downloaded += chunk.len() as u64;
        if let Some(total_size) = total_size {
            let progress = ((downloaded as f32 / total_size as f32) * 100.0).min(100.0);
            update_progress(&state.progress_state, &app, id.clone(), progress, false)?;
        }
    }'''
new = '''    let mut file: Vec<u8> = Vec::new();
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
        let chunk = item?;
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
    )?;'''
if 'update_download_progress' not in s:
    assert old in s, 'download loop not found'
    s = s.replace(old, new, 1)
p.write_text(s)

p = Path('src/progress.rs')
s = p.read_text()
if 'downloaded' not in s:
    s = s.replace('''pub struct ProgressEvent {
    pub id: String,
    pub progress: f32,
    pub finished: bool,
}''', '''pub struct ProgressEvent {
    pub id: String,
    pub progress: f32,
    pub finished: bool,
    /// Bytes downloaded so far (download commands only).
    pub downloaded: Option<f64>,
    /// Total bytes, if known (download commands only).
    pub total: Option<f64>,
}''', 1)
    old = '''    ProgressEvent {
        id: item.id,
        progress: item.progress,
        finished: item.finished,
    }
    .emit(app)?;'''
    assert old in s
    s = s.replace(old, '''    ProgressEvent {
        id: item.id,
        progress: item.progress,
        finished: item.finished,
        downloaded: None,
        total: None,
    }
    .emit(app)?;''', 1)
    s += '''
/// Like update_progress, but also reports downloaded/total byte counts.
pub fn update_download_progress(
    store: &ProgressStore,
    app: &tauri::AppHandle,
    id: String,
    progress: f32,
    finished: bool,
    downloaded: u64,
    total: Option<u64>,
) -> Result<(), Error> {
    let item = ProgressItem {
        id: id.clone(),
        progress,
        finished,
    };
    store.insert(id.clone(), item.clone());

    ProgressEvent {
        id: item.id,
        progress: item.progress,
        finished: item.finished,
        downloaded: Some(downloaded as f64),
        total: total.map(|t| t as f64),
    }
    .emit(app)?;

    Ok(())
}
'''
p.write_text(s)

p = Path('src/lib.rs')
s = p.read_text()
s = s.replace('fs::{download_file, file_exists, get_file_metadata},', 'fs::{download_file, file_exists, get_file_metadata, get_file_size},', 1)
if 'get_file_size,' not in s.split('collect_commands')[1]:
    s = s.replace('            get_file_metadata,\n', '            get_file_metadata,\n            get_file_size,\n', 1)
p.write_text(s)

p = Path('/workspace/en-croissant-android/src/bindings/generated.ts')
s = p.read_text()
if 'getFileSize' not in s:
    anchor = 'async getFileMetadata(path: string)'
    i = s.index(anchor)
    ins = '''async getFileSize(path: string) : Promise<Result<number | null, string>> {
    try {
    return { status: "ok", data: await TAURI_INVOKE("get_file_size", { path }) };
} catch (e) {
    if(e instanceof Error) throw e;
    else return { status: "error", error: e as any };
}
},
'''
    s = s[:i] + ins + s[i:]
s = s.replace('export type ProgressEvent = { id: string; progress: number; finished: boolean }', 'export type ProgressEvent = { id: string; progress: number; finished: boolean; downloaded?: number | null; total?: number | null }')
p.write_text(s)
print('done')
