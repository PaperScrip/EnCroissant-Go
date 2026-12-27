//! Android Foreground Service + PARTIAL_WAKE_LOCK bridge.
//! On Android, calls `org.encroissant.app.KeepAliveService.startFromNative` and
//! `stopFromNative` via JNI so engine-vs-engine matches and game reviews keep
//! running when the screen turns off, and cleanly release the lock when done.
//! On desktop / non-Android platforms, this is a zero-cost no-op.

pub struct KeepAliveGuard {
    tag: String,
    active: bool,
}

impl KeepAliveGuard {
    pub fn acquire(tag: impl Into<String>, title: impl Into<String>) -> Self {
        let tag = tag.into();
        let title = title.into();
        start_keep_alive(&tag, &title);
        Self { tag, active: true }
    }

    pub fn release(mut self) {
        if self.active {
            self.active = false;
            stop_keep_alive(&self.tag);
        }
    }
}

impl Drop for KeepAliveGuard {
    fn drop(&mut self) {
        if self.active {
            self.active = false;
            stop_keep_alive(&self.tag);
        }
    }
}

pub fn acquire(tag: impl Into<String>, title: impl Into<String>) -> KeepAliveGuard {
    KeepAliveGuard::acquire(tag, title)
}

#[cfg(target_os = "android")]
fn start_keep_alive(tag: &str, title: &str) {
    if let Err(err) = call_keep_alive_method(true, tag, Some(title)) {
        log::warn!("android_keepalive start({}) failed: {}", tag, err);
    }
}

#[cfg(target_os = "android")]
fn stop_keep_alive(tag: &str) {
    if let Err(err) = call_keep_alive_method(false, tag, None) {
        log::warn!("android_keepalive stop({}) failed: {}", tag, err);
    }
}

#[cfg(not(target_os = "android"))]
fn start_keep_alive(_tag: &str, _title: &str) {}

#[cfg(not(target_os = "android"))]
fn stop_keep_alive(_tag: &str) {}

#[cfg(target_os = "android")]
fn call_keep_alive_method(start: bool, tag: &str, title: Option<&str>) -> Result<(), String> {
    use jni::objects::{JClass, JObject, JValue};
    use jni::JavaVM;

    let ctx = ndk_context::android_context();
    let vm_ptr = ctx.vm();
    let ctx_ptr = ctx.context();
    if vm_ptr.is_null() || ctx_ptr.is_null() {
        return Err("android_context not initialized".to_string());
    }
    let vm = unsafe { JavaVM::from_raw(vm_ptr.cast()) }.map_err(|e| format!("JavaVM: {e}"))?;
    let mut env = vm.attach_current_thread().map_err(|e| format!("attach: {e}"))?;
    let context_obj = unsafe { JObject::from_raw(ctx_ptr.cast()) };

    // Use the context's ClassLoader so attached native threads can find app classes.
    let class_loader = env
        .call_method(&context_obj, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])
        .and_then(|v| v.l())
        .map_err(|e| {
            let _ = env.exception_clear();
            format!("getClassLoader: {e}")
        })?;
    let class_name = env
        .new_string("org.encroissant.app.KeepAliveService")
        .map_err(|e| format!("new_string class: {e}"))?;
    let cls_obj = env
        .call_method(
            &class_loader,
            "loadClass",
            "(Ljava/lang/String;)Ljava/lang/Class;",
            &[JValue::Object(&class_name)],
        )
        .and_then(|v| v.l())
        .map_err(|e| {
            let _ = env.exception_clear();
            format!("loadClass: {e}")
        })?;
    let cls = JClass::from(cls_obj);

    let j_tag = env.new_string(tag).map_err(|e| format!("new_string tag: {e}"))?;

    let call_res = if start {
        let j_title = env
            .new_string(title.unwrap_or("EnCroissant-Go 后台引擎运行中"))
            .map_err(|e| format!("new_string title: {e}"))?;
        env.call_static_method(
            &cls,
            "startFromNative",
            "(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;)V",
            &[
                JValue::Object(&context_obj),
                JValue::Object(&j_tag),
                JValue::Object(&j_title),
            ],
        )
    } else {
        env.call_static_method(
            &cls,
            "stopFromNative",
            "(Landroid/content/Context;Ljava/lang/String;)V",
            &[JValue::Object(&context_obj), JValue::Object(&j_tag)],
        )
    };

    // Important: do not drop the global android_context JObject reference!
    std::mem::forget(context_obj);

    if let Err(e) = call_res {
        let _ = env.exception_clear();
        return Err(format!("call_static_method: {e}"));
    }
    Ok(())
}
