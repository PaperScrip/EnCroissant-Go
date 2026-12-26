
from pathlib import Path
os_chdir = '/workspace/en-croissant-android/src-tauri'
import os
os.chdir(os_chdir)

p = Path('src/lib.rs')
s = p.read_text()
if 'ANDROID_APP_DATA_DIR' not in s:
    s = s.replace('mod sound;\n', '''mod sound;

/// Android: the app's persistent data directory (same as the frontend appDataDir()).
#[cfg(target_os = "android")]
pub static ANDROID_APP_DATA_DIR: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
''', 1)
    anchor = '            log::info!("Setting up application");\n'
    assert anchor in s
    s = s.replace(anchor, anchor + '''
            #[cfg(target_os = "android")]
            {
                match app.path().app_data_dir() {
                    Ok(dir) => {
                        let lc0_dir = dir.join("lc0");
                        if let Err(err) = std::fs::create_dir_all(&lc0_dir) {
                            log::warn!("Failed to create {}: {err}", lc0_dir.display());
                        }
                        let _ = ANDROID_APP_DATA_DIR.set(dir);
                    }
                    Err(err) => log::warn!("Failed to resolve Android app data dir: {err}"),
                }
            }
''', 1)
p.write_text(s)

p = Path('src/engine/process.rs')
s = p.read_text()
old = '''        #[cfg(target_os = "android")]
        command.current_dir(std::env::temp_dir());
        #[cfg(not(target_os = "android"))]
        command.current_dir(path.parent().unwrap_or(&path));'''
new = '''        #[cfg(target_os = "android")]
        {
            // Lc0's OpenCL backend stores its SGEMM autotuner cache (leelaz_opencl_tuning) in
            // $XDG_CACHE_HOME/lc0/ when XDG_CACHE_HOME is set, otherwise in $HOME/.cache/lc0/,
            // otherwise relative to the working directory. Point both the working directory and
            // XDG_CACHE_HOME at the persistent app data dir so the tuning survives restarts and
            // overwrite installs: <appDataDir>/lc0/leelaz_opencl_tuning.
            let is_lc0 = path
                .file_name()
                .and_then(|n| n.to_str())
                .map(|n| n.to_ascii_lowercase().contains("lc0"))
                .unwrap_or(false);
            let lc0_dirs = if is_lc0 {
                crate::ANDROID_APP_DATA_DIR.get().map(|base| {
                    let lc0_dir = base.join("lc0");
                    if let Err(err) = std::fs::create_dir_all(&lc0_dir) {
                        log::warn!("Failed to create {}: {err}", lc0_dir.display());
                    }
                    (base.clone(), lc0_dir)
                })
            } else {
                None
            };
            if let Some((base, lc0_dir)) = lc0_dirs {
                command.current_dir(&lc0_dir);
                command.env("XDG_CACHE_HOME", &base);
            } else {
                command.current_dir(std::env::temp_dir());
            }
        }
        #[cfg(not(target_os = "android"))]
        command.current_dir(path.parent().unwrap_or(&path));'''
assert old in s
s = s.replace(old, new, 1)
p.write_text(s)
print('ok')
