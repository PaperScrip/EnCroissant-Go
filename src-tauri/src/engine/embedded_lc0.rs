use std::{
    ffi::{c_char, c_int, c_void, CStr, CString},
    io,
    path::Path,
    sync::{
        atomic::{AtomicBool, Ordering},
        OnceLock,
    },
};

// Android aarch64 (<dlfcn.h>, __LP64__): RTLD_NOW = 2, RTLD_LOCAL = 0.
const RTLD_NOW: c_int = 2;
const RTLD_LOCAL: c_int = 0;

extern "C" {
    fn dlopen(filename: *const c_char, flag: c_int) -> *mut c_void;
    fn dlsym(handle: *mut c_void, symbol: *const c_char) -> *mut c_void;
    fn dlerror() -> *const c_char;
}

type CreateFn = unsafe extern "C" fn(*const c_char) -> *mut c_void;
type SendLineFn = unsafe extern "C" fn(*mut c_void, *const c_char) -> c_int;
type ReadLineFn = unsafe extern "C" fn(*mut c_void, *mut c_char, usize) -> c_int;
type StopFn = unsafe extern "C" fn(*mut c_void);
type DestroyFn = unsafe extern "C" fn(*mut c_void);
type LastErrorFn = unsafe extern "C" fn(*mut c_void, *mut c_char, usize) -> c_int;

struct Lc0EmbeddedLib {
    _handle: *mut c_void,
    create: CreateFn,
    send_line: SendLineFn,
    read_line: ReadLineFn,
    stop: StopFn,
    destroy: DestroyFn,
    last_error: LastErrorFn,
}

// Library handle and resolved C function pointers live for the lifetime of the process.
unsafe impl Send for Lc0EmbeddedLib {}
unsafe impl Sync for Lc0EmbeddedLib {}

static EMBEDDED_LIB: OnceLock<Result<Lc0EmbeddedLib, String>> = OnceLock::new();

unsafe fn last_dlerror() -> String {
    let err = dlerror();
    if err.is_null() {
        "unknown dlopen/dlsym error".to_string()
    } else {
        CStr::from_ptr(err).to_string_lossy().into_owned()
    }
}

unsafe fn load_sym<T>(handle: *mut c_void, name: &[u8]) -> Result<T, String> {
    let ptr = dlsym(handle, name.as_ptr() as *const c_char);
    if ptr.is_null() {
        let sym_name = CStr::from_bytes_with_nul(name)
            .map(|c| c.to_string_lossy().into_owned())
            .unwrap_or_else(|_| "<invalid>".to_string());
        return Err(format!("dlsym({sym_name}) failed: {}", last_dlerror()));
    }
    Ok(std::mem::transmute_copy(&ptr))
}

fn load_library() -> Result<&'static Lc0EmbeddedLib, String> {
    EMBEDDED_LIB
        .get_or_init(|| unsafe {
            let lib_name = b"liblc0_embedded.so\0";
            let handle = dlopen(lib_name.as_ptr() as *const c_char, RTLD_NOW | RTLD_LOCAL);
            if handle.is_null() {
                return Err(format!(
                    "dlopen(liblc0_embedded.so) failed: {}",
                    last_dlerror()
                ));
            }
            let create: CreateFn = load_sym(handle, b"lc0_embedded_create\0")?;
            let send_line: SendLineFn = load_sym(handle, b"lc0_embedded_send_line\0")?;
            let read_line: ReadLineFn = load_sym(handle, b"lc0_embedded_read_line\0")?;
            let stop: StopFn = load_sym(handle, b"lc0_embedded_stop\0")?;
            let destroy: DestroyFn = load_sym(handle, b"lc0_embedded_destroy\0")?;
            let last_error: LastErrorFn = load_sym(handle, b"lc0_embedded_last_error\0")?;
            Ok(Lc0EmbeddedLib {
                _handle: handle,
                create,
                send_line,
                read_line,
                stop,
                destroy,
                last_error,
            })
        })
        .as_ref()
        .map_err(|e| e.clone())
}

pub struct EmbeddedLc0Session {
    lib: &'static Lc0EmbeddedLib,
    handle: *mut c_void,
    stopped: AtomicBool,
}

// The underlying C++ Lc0EmbeddedSession synchronizes all queue and error access with mutexes.
unsafe impl Send for EmbeddedLc0Session {}
unsafe impl Sync for EmbeddedLc0Session {}

impl EmbeddedLc0Session {
    /// Creates an in-process Lc0 session inside Android's classloader-namespace so
    /// <uses-native-library android:name="libOpenCL.so" /> allows Adreno OpenCL GPU acceleration.
    /// `cache_base_dir` should be the writable appDataDir so Lc0 stores its SGEMM tuning cache at
    /// `<cache_base_dir>/lc0/leelaz_opencl_tuning`.
    pub fn new(cache_base_dir: Option<&Path>) -> Result<Self, String> {
        let lib = load_library()?;
        let c_dir = cache_base_dir
            .and_then(|p| p.to_str())
            .and_then(|s| CString::new(s).ok());
        let dir_ptr = c_dir
            .as_ref()
            .map(|c| c.as_ptr())
            .unwrap_or(std::ptr::null());
        let handle = unsafe { (lib.create)(dir_ptr) };
        if handle.is_null() {
            return Err("lc0_embedded_create returned null".to_string());
        }
        Ok(Self {
            lib,
            handle,
            stopped: AtomicBool::new(false),
        })
    }

    pub fn send_line(&self, line: &str) -> io::Result<()> {
        if self.stopped.load(Ordering::Acquire) {
            return Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                "embedded Lc0 session is closed",
            ));
        }
        let cleaned = line.trim_end_matches(|c| c == '\r' || c == '\n');
        let c_line = CString::new(cleaned).map_err(|_| {
            io::Error::new(
                io::ErrorKind::InvalidInput,
                "UCI command contains interior NUL byte",
            )
        })?;
        let rc = unsafe { (self.lib.send_line)(self.handle, c_line.as_ptr()) };
        if rc == 0 {
            Ok(())
        } else {
            let err = self.last_error();
            Err(io::Error::new(
                io::ErrorKind::BrokenPipe,
                if err.is_empty() {
                    "embedded Lc0 send_line failed".to_string()
                } else {
                    err
                },
            ))
        }
    }

    pub fn read_line_blocking(&self) -> io::Result<Option<String>> {
        let mut buf = vec![0u8; 16384];
        let rc = unsafe {
            (self.lib.read_line)(self.handle, buf.as_mut_ptr() as *mut c_char, buf.len())
        };
        if rc >= 0 {
            let len = (rc as usize).min(buf.len());
            let line = String::from_utf8_lossy(&buf[..len]).into_owned();
            Ok(Some(line))
        } else if rc == -1 {
            Ok(None)
        } else {
            let err = self.last_error();
            Err(io::Error::other(if err.is_empty() {
                "embedded Lc0 worker exited with error".to_string()
            } else {
                err
            }))
        }
    }

    pub fn last_error(&self) -> String {
        let mut buf = vec![0u8; 2048];
        let rc = unsafe {
            (self.lib.last_error)(self.handle, buf.as_mut_ptr() as *mut c_char, buf.len())
        };
        if rc > 0 {
            let len = (rc as usize).min(buf.len());
            String::from_utf8_lossy(&buf[..len]).into_owned()
        } else {
            String::new()
        }
    }

    pub fn stop(&self) {
        if !self.stopped.swap(true, Ordering::AcqRel) {
            unsafe { (self.lib.stop)(self.handle) };
        }
    }
}

impl Drop for EmbeddedLc0Session {
    fn drop(&mut self) {
        self.stop();
        unsafe { (self.lib.destroy)(self.handle) };
    }
}
