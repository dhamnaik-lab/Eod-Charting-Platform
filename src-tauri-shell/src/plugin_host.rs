//! The plugin host: the commands of the windows. The registry is in the core crate.
pub use eod_core::plugin_host::*;
use eod_plugin_sdk::v1::HostContext;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Runtime};

/// The process-wide registry with the built-in plugins in it, also before the app's start
/// has registered them, as in a test or a maintenance tool.
pub(crate) fn installed_plugins() -> &'static BackendPluginRegistry {
    crate::india_plugins::register_builtin_plugins();
    global_registry()
}

/// Emit a structured plugin event on `plugin:event:<pluginId>`.
pub fn emit_plugin_event<R: Runtime>(
    app: &AppHandle<R>,
    plugin_id: &str,
    event_name: &str,
    payload: Value,
) -> Result<(), String> {
    app.emit(
        &plugin_event_channel(plugin_id),
        PluginEventEnvelope {
            event_name: event_name.to_string(),
            payload,
        },
    )
    .map_err(|error| error.to_string())
}

#[tauri::command]
pub fn get_runtime_capabilities(app: AppHandle) -> Result<RuntimeCapabilitiesV1, String> {
    let (build_profile, data_mode) = crate::runtime::resolve_runtime_context(&app)
        .map(|context| (context.build_profile, context.data_mode))
        .unwrap_or_else(|_| {
            (
                if cfg!(debug_assertions) {
                    "debug"
                } else {
                    "release"
                },
                "system",
            )
        });
    Ok(global_registry().runtime_capabilities(build_profile, data_mode))
}

#[tauri::command]
pub async fn plugin_command(app: AppHandle, input: PluginCommandInput) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || {
        crate::india_plugins::register_builtin_plugins();
        let active_database_folder = crate::database::resolve_active_database_folder(&app)?;
        if let Some(folder) = active_database_folder.as_deref() {
            let plugin_id = input.plugin_id.trim().to_owned();
            let host = crate::database::data_feed_host::CoreDataFeedHost::new(
                Some(&app),
                folder,
                &plugin_id,
            );
            let ctx = HostContext::new()
                .with_database_folder(folder)
                .with_data_feed(&host);
            dispatch_plugin_command_with_context(global_registry(), &ctx, input)
        } else {
            dispatch_plugin_command_with_registry(global_registry(), None, input)
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(all(
    test,
    any(feature = "plugin-india-bhavcopy", feature = "plugin-india-ca")
))]
mod india_tests;
