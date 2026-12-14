//! Shared WebView2 browser collector for official NSE/BSE sources.
//!
//! Serializes browser sessions and captures one scoped response at a time.
//! Bhavcopy-independent: the bse_price_history module re-exports these
//! items, while feature modules (BSE master transport, name history) import
//! them from here so database never depends on the Bhavcopy module (P0-D3).
//! This module imports nothing from the Bhavcopy module.
use std::fs;
use std::sync::atomic::AtomicBool;
#[cfg(windows)]
use std::sync::atomic::Ordering;
use std::sync::{Arc, Mutex, OnceLock};
#[cfg(windows)]
use std::{
    path::PathBuf,
    sync::mpsc::{self, Receiver, SyncSender},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Manager};

#[cfg(windows)]
const LABEL: &str = "bse-price-history-source";
#[cfg(windows)]
const MAX_BYTES: usize = 8 * 1024 * 1024;
#[cfg(windows)]
const TIMEOUT: Duration = Duration::from_secs(60);
static BROWSER_SESSION: OnceLock<Mutex<()>> = OnceLock::new();

pub(crate) trait BrowserRequest: Clone + Send + Sync + 'static {
    fn validate_download(&self, _bytes: &[u8]) -> Result<usize, String> {
        Err("This source does not allow native downloads.".into())
    }
    fn download_body_capture(&self) -> bool {
        false
    }
    fn page_url(&self) -> &'static str;
    fn request_url(&self) -> &str;
    fn matches(&self, raw: &str) -> bool;
    fn permits_resource(&self, raw: &str) -> bool;
    fn validate(&self, status: i32, bytes: &[u8]) -> Result<usize, String>;
}

pub(crate) fn collect_official<S: BrowserRequest>(
    app: AppHandle,
    scope: S,
    cancelled: Arc<AtomicBool>,
) -> Result<Vec<u8>, String> {
    let _session = BROWSER_SESSION
        .get_or_init(|| Mutex::new(()))
        .lock()
        .map_err(|e| e.to_string())?;
    let profile = app
        .path()
        .app_cache_dir()
        .map_err(|e| e.to_string())?
        .join("bse-price-history-browser");
    fs::create_dir_all(&profile).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        native::collect(app, scope, profile, cancelled)
    }
    #[cfg(not(windows))]
    {
        let _ = (scope, profile, cancelled);
        Err("BSE browser fallback requires Windows.".into())
    }
}

#[cfg(all(test, windows))]
pub(crate) fn collect_proof<S: BrowserRequest>(
    app: AppHandle,
    scope: S,
    profile: PathBuf,
    stop: Arc<AtomicBool>,
) -> Result<Vec<u8>, String> {
    native::collect(app, scope, profile, stop)
}

#[cfg(windows)]
mod native {
    use super::*;
    use tauri::{
        webview::{DownloadEvent, NewWindowResponse},
        AppHandle, Manager, WebviewUrl, WebviewWindowBuilder,
    };
    use webview2_com::{
        BytesReceivedChangedEventHandler, CoTaskMemPWSTR, DownloadStartingEventHandler,
        Microsoft::Web::WebView2::Win32::*, PermissionRequestedEventHandler,
        WebResourceRequestedEventHandler, WebResourceResponseReceivedEventHandler,
        WebResourceResponseViewGetContentCompletedHandler,
    };
    use windows::{
        core::{w, Interface, PWSTR},
        Win32::System::Com::IStream,
    };

    struct Completion {
        finished: AtomicBool,
        sender: SyncSender<Result<Vec<u8>, String>>,
    }

    impl Completion {
        fn finish(&self, result: Result<Vec<u8>, String>) {
            if !self.finished.swap(true, Ordering::SeqCst) {
                let _ = self.sender.try_send(result);
            }
        }
    }

    #[derive(Default)]
    struct Tokens {
        request: Option<i64>,
        response: Option<i64>,
        permission: Option<i64>,
        download: Option<i64>,
    }

    fn lock_tokens(tokens: &Mutex<Tokens>) -> std::sync::MutexGuard<'_, Tokens> {
        tokens
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }

    fn read_bounded_download_file(path: &std::path::Path, limit: usize) -> Result<Vec<u8>, String> {
        use std::io::Read;
        let file = fs::File::open(path).map_err(|e| e.to_string())?;
        let mut bytes = Vec::new();
        file.take((limit + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() > limit {
            return Err("BSE download exceeded the byte limit.".into());
        }
        Ok(bytes)
    }

    thread_local! {
        // COM download operations stay on the WebView UI thread and are
        // cancelled/unregistered before destroying this serialized window.
        static DOWNLOAD_OPERATIONS: std::cell::RefCell<Vec<(ICoreWebView2DownloadOperation,i64)>> = const { std::cell::RefCell::new(Vec::new()) };
    }

    unsafe fn install_download_limit<S: BrowserRequest>(
        core: &ICoreWebView2,
        scope: S,
        done: Arc<Completion>,
        tokens: &Arc<Mutex<Tokens>>,
    ) -> windows::core::Result<()> {
        let core4: ICoreWebView2_4 = core.cast()?;
        let mut token = 0;
        core4.add_DownloadStarting(
            &DownloadStartingEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let operation = args.DownloadOperation()?;
                let mut raw = PWSTR::null();
                operation.Uri(&mut raw)?;
                let url = CoTaskMemPWSTR::from(raw).to_string();
                if done.finished.load(Ordering::SeqCst) || !scope.matches(&url) {
                    args.SetCancel(true)?;
                    return Ok(());
                }
                let mut total = 0;
                operation.TotalBytesToReceive(&mut total)?;
                if total > MAX_BYTES as i64 {
                    args.SetCancel(true)?;
                    done.finish(Err("BSE download exceeds the byte limit.".into()));
                    return Ok(());
                }
                let size_done = done.clone();
                let mut size_token = 0;
                operation.add_BytesReceivedChanged(
                    &BytesReceivedChangedEventHandler::create(Box::new(move |operation, _| {
                        if let Some(operation) = operation {
                            let mut bytes = 0;
                            operation.BytesReceived(&mut bytes)?;
                            if bytes > MAX_BYTES as i64 {
                                let _ = operation.Cancel();
                                size_done
                                    .finish(Err("BSE download exceeded the byte limit.".into()));
                            }
                        }
                        Ok(())
                    })),
                    &mut size_token,
                )?;
                DOWNLOAD_OPERATIONS
                    .with(|operations| operations.borrow_mut().push((operation, size_token)));
                Ok(())
            })),
            &mut token,
        )?;
        lock_tokens(tokens).download = Some(token);
        Ok(())
    }

    struct DownloadFile {
        folder: PathBuf,
    }
    impl DownloadFile {
        fn new() -> Result<Self, String> {
            let folder = std::env::temp_dir().join(format!(
                "eod-bse-source-{}-{}",
                std::process::id(),
                chrono::Utc::now().format("%Y%m%d%H%M%S%.9f")
            ));
            fs::create_dir(&folder).map_err(|e| e.to_string())?;
            Ok(Self { folder })
        }
        fn path(&self) -> PathBuf {
            self.folder.join("response.bin")
        }
        fn cleanup(&self) -> Result<(), String> {
            // Only this freshly-created directory and fixed filename are removed.
            for _ in 0..20 {
                match fs::remove_file(self.path()) {
                    Ok(()) => break,
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
                    Err(_) => std::thread::sleep(Duration::from_millis(50)),
                }
            }
            match fs::remove_dir(&self.folder) {
                Ok(()) => Ok(()),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
                Err(e) => Err(format!("BSE temporary capture cleanup: {e}")),
            }
        }
    }
    impl Drop for DownloadFile {
        fn drop(&mut self) {
            let _ = self.cleanup();
        }
    }

    unsafe fn request_uri(
        request: &ICoreWebView2WebResourceRequest,
    ) -> windows::core::Result<String> {
        let mut uri = PWSTR::null();
        request.Uri(&mut uri)?;
        Ok(CoTaskMemPWSTR::from(uri).to_string())
    }

    unsafe fn read_body(stream: &IStream) -> Result<Vec<u8>, String> {
        let mut bytes = Vec::new();
        loop {
            let mut chunk = [0u8; 16384];
            let mut read = 0u32;
            stream
                .Read(
                    chunk.as_mut_ptr().cast(),
                    chunk.len() as u32,
                    Some(&mut read),
                )
                .ok()
                .map_err(|e| e.to_string())?;
            if bytes.len() + read as usize > MAX_BYTES {
                return Err("BSE browser response exceeded the byte limit.".into());
            }
            bytes.extend_from_slice(&chunk[..read as usize]);
            if read == 0 {
                return Ok(bytes);
            }
        }
    }

    unsafe fn install<S: BrowserRequest>(
        platform: tauri::webview::PlatformWebview,
        scope: S,
        completion: Arc<Completion>,
        tokens: Arc<Mutex<Tokens>>,
    ) -> windows::core::Result<()> {
        let core = platform.controller().CoreWebView2()?;
        let core2: ICoreWebView2_2 = core.cast()?;
        if scope.download_body_capture() {
            install_download_limit(&core, scope.clone(), completion.clone(), &tokens)?;
        }
        let settings = core.Settings()?;
        settings.SetIsWebMessageEnabled(false)?;
        settings.SetAreHostObjectsAllowed(false)?;
        settings.SetAreDefaultScriptDialogsEnabled(false)?;
        settings.SetAreDevToolsEnabled(false)?;
        let mut messaging = windows::core::BOOL::default();
        settings.IsWebMessageEnabled(&mut messaging)?;
        if messaging.as_bool() {
            return Err(windows::core::Error::from_hresult(windows::core::HRESULT(
                0x80004005u32 as i32,
            )));
        }
        let mut token = 0;
        core.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                if let Some(args) = args {
                    args.SetState(COREWEBVIEW2_PERMISSION_STATE_DENY)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        lock_tokens(&tokens).permission = Some(token);

        core.AddWebResourceRequestedFilter(w!("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?;
        let policy = scope.clone();
        let environment = platform.environment();
        let request_completion = completion.clone();
        core.add_WebResourceRequested(
            &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                let result = (|| -> windows::core::Result<()> {
                    if let Some(args) = args {
                        let uri = request_uri(&args.Request()?)?;
                        if request_completion.finished.load(Ordering::SeqCst)
                            || !policy.permits_resource(&uri)
                        {
                            let response = environment.CreateWebResourceResponse(
                                None::<&IStream>,
                                403,
                                w!("Blocked by source collector"),
                                w!("Content-Length: 0\r\n"),
                            )?;
                            args.SetResponse(&response)?;
                        }
                    }
                    Ok(())
                })();
                if let Err(error) = result {
                    request_completion.finish(Err(format!("BSE browser request guard: {error}")));
                }
                Ok(())
            })),
            &mut token,
        )?;
        lock_tokens(&tokens).request = Some(token);

        let page_url = scope.page_url();
        core2.add_WebResourceResponseReceived(
            &WebResourceResponseReceivedEventHandler::create(Box::new(move |_, args| {
                if completion.finished.load(Ordering::SeqCst) {
                    return Ok(());
                }
                let result = (|| -> windows::core::Result<()> {
                    let Some(args) = args else { return Ok(()) };
                    if !scope.matches(&request_uri(&args.Request()?)?) {
                        return Ok(());
                    }
                    let response = args.Response()?;
                    let mut status = 0;
                    response.StatusCode(&mut status)?;
                    if status != 200 {
                        completion.finish(Err(format!("BSE browser API returned HTTP {status}.")));
                        return Ok(());
                    }
                    let done = completion.clone();
                    let response_scope = scope.clone();
                    response.GetContent(
                        &WebResourceResponseViewGetContentCompletedHandler::create(Box::new(
                            move |status, stream| {
                                if done.finished.load(Ordering::SeqCst) {
                                    return Ok(());
                                }
                                if stream.is_none() && response_scope.download_body_capture() {
                                    return Ok(());
                                }
                                let result = status
                                    .map_err(|e| e.to_string())
                                    .and_then(|_| {
                                        read_body(
                                            &stream.ok_or("BSE browser response has no body.")?,
                                        )
                                    })
                                    .and_then(|bytes| {
                                        response_scope.validate(200, &bytes).map(|_| bytes)
                                    });
                                done.finish(result);
                                Ok(())
                            },
                        )),
                    )?;
                    Ok(())
                })();
                if let Err(error) = result {
                    completion.finish(Err(format!("BSE browser response capture: {error}")));
                }
                Ok(())
            })),
            &mut token,
        )?;
        lock_tokens(&tokens).response = Some(token);
        let page = CoTaskMemPWSTR::from(page_url);
        core.Navigate(*page.as_ref().as_pcwstr())?;
        Ok(())
    }

    fn wait_result(
        receiver: Receiver<Result<Vec<u8>, String>>,
        cancelled: &AtomicBool,
        deadline: Instant,
    ) -> Result<Vec<u8>, String> {
        loop {
            if cancelled.load(Ordering::SeqCst) {
                return Err(
                    "BSE history download cancelled. Completed source files are retained.".into(),
                );
            }
            if Instant::now() >= deadline {
                return Err("BSE browser collection timed out after 60 seconds.".into());
            }
            match receiver.recv_timeout(Duration::from_millis(100)) {
                Ok(result) => return result,
                Err(mpsc::RecvTimeoutError::Timeout) => {}
                Err(error) => return Err(format!("BSE browser collector disconnected: {error}")),
            }
        }
    }

    #[test]
    fn temporary_download_capture_is_removed_without_touching_other_files() {
        let other = tempfile::tempdir().unwrap();
        let sentinel = other.path().join("keep.txt");
        fs::write(&sentinel, "keep").unwrap();
        let capture = DownloadFile::new().unwrap();
        let folder = capture.folder.clone();
        fs::write(capture.path(), "source").unwrap();
        capture.cleanup().unwrap();
        assert!(!folder.exists());
        assert_eq!(fs::read_to_string(sentinel).unwrap(), "keep");
    }

    #[test]
    fn cancelled_and_expired_browser_waits_return_without_a_response() {
        let (_sender, receiver) = mpsc::sync_channel(1);
        assert!(
            wait_result(receiver, &AtomicBool::new(true), Instant::now() + TIMEOUT)
                .unwrap_err()
                .contains("cancelled")
        );
        let (_sender, receiver) = mpsc::sync_channel(1);
        assert!(
            wait_result(receiver, &AtomicBool::new(false), Instant::now())
                .unwrap_err()
                .contains("timed out")
        );
    }

    #[test]
    fn bounded_download_file_accepts_within_limit_and_rejects_oversized() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("response.bin");
        fs::write(&path, vec![b'a'; 16]).unwrap();
        assert_eq!(read_bounded_download_file(&path, 16).unwrap().len(), 16);
        let err = read_bounded_download_file(&path, 15).unwrap_err();
        assert!(err.contains("exceeded the byte limit"), "{err}");
    }

    #[test]
    fn lock_tokens_recovers_from_poisoned_mutex_without_panicking() {
        let tokens = Arc::new(Mutex::new(Tokens::default()));
        let poisoned = Arc::clone(&tokens);
        let _ = std::thread::spawn(move || {
            let mut guard = poisoned.lock().unwrap();
            guard.request = Some(42);
            panic!("intentional poison");
        })
        .join();
        assert_eq!(lock_tokens(&tokens).request, Some(42));
    }

    pub(crate) fn collect<S: BrowserRequest>(
        app: AppHandle,
        scope: S,
        profile: PathBuf,
        cancelled: Arc<AtomicBool>,
    ) -> Result<Vec<u8>, String> {
        if cancelled.load(Ordering::SeqCst) {
            return Err(
                "BSE history download cancelled. Completed source files are retained.".into(),
            );
        }
        let deadline = Instant::now() + TIMEOUT;
        let (ready, initialized) = mpsc::sync_channel(1);
        let (sender, receiver) = mpsc::sync_channel(1);
        let completion = Arc::new(Completion {
            finished: AtomicBool::new(false),
            sender,
        });
        let tokens = Arc::new(Mutex::new(Tokens::default()));
        let setup_done = completion.clone();
        let download = DownloadFile::new()?;
        let download_path = download.path();
        let setup_tokens = tokens.clone();
        let handle = app.clone();
        app.run_on_main_thread(move || {
        if setup_done.finished.load(Ordering::SeqCst) { let _ = ready.try_send(()); return }
        let navigation_done = setup_done.clone();
        let navigation_scope=scope.clone();
        let page_done = setup_done.clone();
        let download_done=setup_done.clone(); let download_scope=scope.clone();
        let triggered = AtomicBool::new(false);
        let page_url = scope.page_url();
        // Drain the body with an explicit bound. Large CSV/ZIP responses can
        // otherwise stall under Fetch backpressure before native GetContent
        // completes. Bytes still enter Rust only through native response capture.
        let script = if scope.download_body_capture() {
            format!("(() => {{ const link = document.createElement('a'); link.href = {}; link.download = 'response.bin'; document.body.appendChild(link); link.click(); link.remove(); }})();",serde_json::to_string(scope.request_url()).unwrap())
        } else {
            format!("void fetch({}, {{credentials:'omit',cache:'no-store',redirect:'error'}}).then(async response => {{ const reader = response.body?.getReader(); if (!reader) return; let total = 0; while (true) {{ const part = await reader.read(); if (part.done) break; total += part.value.byteLength; if (total > {}) {{ await reader.cancel(); break; }} }} }}).catch(() => {{}});", serde_json::to_string(scope.request_url()).unwrap(), MAX_BYTES)
        };
        let window = WebviewWindowBuilder::new(&handle, LABEL, WebviewUrl::External("about:blank".parse().unwrap()))
            .title("BSE official source collection")
            .visible(false).skip_taskbar(true).incognito(true).data_directory(profile)
            .devtools(false).disable_drag_drop_handler()
            .on_navigation(move |url| {
                let allowed = url.as_str() == "about:blank" || url.as_str() == page_url || (navigation_scope.download_body_capture() && navigation_scope.matches(url.as_str()));
                if !allowed { navigation_done.finish(Err(format!("BSE browser unexpected navigation: {}", url.origin().ascii_serialization()))); }
                allowed
            })
            .on_new_window(|_, _| NewWindowResponse::Deny)
            .on_download(move |_, event| {
                match event {
                    DownloadEvent::Requested{url,destination} => {
                        if download_done.finished.load(Ordering::SeqCst) || !download_scope.download_body_capture() || !download_scope.matches(url.as_str()) {return false}
                        *destination=download_path.clone(); true
                    },
                    DownloadEvent::Finished{url,path,success} => {
                        if download_done.finished.load(Ordering::SeqCst) {return false}
                        let result=(|| -> Result<Vec<u8>,String> {
                            let path_matches=matches!((path.as_ref().and_then(|p|p.canonicalize().ok()),download_path.canonicalize().ok()),(Some(actual),Some(expected)) if actual==expected);
                            if !success || !download_scope.matches(url.as_str()) || !path_matches {return Err(format!("BSE controlled download verification: success={success}; scopedUrl={}; destination={path_matches}",download_scope.matches(url.as_str())))}
                            let bytes = read_bounded_download_file(&download_path, MAX_BYTES)?;
                            download_scope.validate_download(&bytes)?;
                            Ok(bytes)
                        })();
                        match result {Ok(bytes)=>download_done.finish(Ok(bytes)),Err(error)=>download_done.finish(Err(error))}; true
                    },
                    _=>false,
                }
            })
            .on_page_load(move |window, payload| {
                if payload.url().as_str() == page_url
                    && payload.event() == tauri::webview::PageLoadEvent::Finished
                    && !page_done.finished.load(Ordering::SeqCst)
                    && !triggered.swap(true, Ordering::SeqCst)
                {
                    if let Err(error) = window.eval(&script) { page_done.finish(Err(format!("BSE browser request dispatch: {error}"))); }
                }
            }).build();
        match window {
            Ok(window) => {
                let closed = setup_done.clone();
                window.on_window_event(move |event| {
                    if matches!(event, tauri::WindowEvent::Destroyed | tauri::WindowEvent::CloseRequested { .. }) {
                        closed.finish(Err("BSE collection window closed. Completed windows are saved.".into()));
                    }
                });
                if setup_done.finished.load(Ordering::SeqCst) { let _ = window.destroy(); let _ = ready.try_send(()); return }
                let failed = setup_done.clone();
                let setup_failed = ready.clone();
                if let Err(error) = window.with_webview(move |platform| unsafe {
                    if let Err(error) = install(platform, scope, setup_done.clone(), setup_tokens) {
                        setup_done.finish(Err(format!("BSE native browser setup: {error}")));
                    }
                    let _ = ready.try_send(());
                }) { failed.finish(Err(error.to_string())); let _ = setup_failed.try_send(()); }
            }
            Err(error) => { setup_done.finish(Err(format!("BSE browser creation: {error}"))); let _ = ready.try_send(()); }
        }
    }).map_err(|e| e.to_string())?;
        // Do not tear down a half-created window. Native initialization must
        // acknowledge registration first, even if cancellation arrived meanwhile.
        let result =
            match initialized.recv_timeout(deadline.saturating_duration_since(Instant::now())) {
                Ok(()) => wait_result(receiver, &cancelled, deadline),
                Err(error) => Err(format!(
                    "BSE browser initialization did not complete: {error}"
                )),
            };
        completion.finished.store(true, Ordering::SeqCst);
        // Explicitly remove native handlers, stop requests, then destroy this window.
        let (cleaned, cleanup) = mpsc::sync_channel(1);
        let cleanup_app = app.clone();
        app.run_on_main_thread(move || {
            if let Some(window) = cleanup_app.get_webview_window(LABEL) {
                let destroyed = cleaned.clone();
                window.on_window_event(move |event| {
                    if matches!(event, tauri::WindowEvent::Destroyed) {
                        let _ = destroyed.try_send(Ok(()));
                    }
                });
                let close_window = window.clone();
                let failed = cleaned.clone();
                if let Err(error) = window.with_webview(move |platform| unsafe {
                    let core = platform.controller().CoreWebView2();
                    if let Ok(core) = core {
                        let _ = core.Stop();
                        DOWNLOAD_OPERATIONS.with(|operations| {
                            for (operation, token) in operations.borrow_mut().drain(..) {
                                let _ = operation.Cancel();
                                let _ = operation.remove_BytesReceivedChanged(token);
                            }
                        });
                        let tokens = lock_tokens(&tokens);
                        if let (Ok(core4), Some(token)) =
                            (core.cast::<ICoreWebView2_4>(), tokens.download)
                        {
                            let _ = core4.remove_DownloadStarting(token);
                        }
                        if let Some(t) = tokens.request {
                            let _ = core.remove_WebResourceRequested(t);
                        }
                        if let Some(t) = tokens.permission {
                            let _ = core.remove_PermissionRequested(t);
                        }
                        if let (Ok(core2), Some(t)) =
                            (core.cast::<ICoreWebView2_2>(), tokens.response)
                        {
                            let _ = core2.remove_WebResourceResponseReceived(t);
                        }
                    }
                    if let Err(error) = close_window.destroy() {
                        let _ = cleaned.try_send(Err(error.to_string()));
                    }
                }) {
                    let _ = window.destroy();
                    let _ = failed.try_send(Err(error.to_string()));
                }
            } else {
                let _ = cleaned.try_send(Ok(()));
            }
        })
        .map_err(|e| e.to_string())?;
        cleanup
            .recv_timeout(Duration::from_secs(5))
            .map_err(|e| format!("BSE browser cleanup incomplete: {e}"))??;
        download.cleanup()?;
        result
    }
}
