mod harness;
#[cfg(unix)]
mod host;
mod settings;
mod store;
mod sandbox;
mod skills;
mod workspace;

use serde_json::{json, Value};
use std::sync::Arc;
use tauri::{Emitter, Manager};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

struct Desktop {
    settings: Arc<settings::Settings>,
    chats: Arc<store::Store>,
    harnesses: Arc<harness::HarnessManager>,
    workspace: workspace::Workspace,
}
fn text<'a>(params: &'a Value, key: &str) -> Result<&'a str, String> {
    params[key]
        .as_str()
        .ok_or_else(|| format!("Missing string parameter: {key}"))
}

impl Desktop {
    async fn request(
        &self,
        app: &tauri::AppHandle,
        method: &str,
        params: Value,
    ) -> Result<Value, String> {
        match method {
            "listHarnesses" => self.harnesses.list_harnesses().await,
            "listCapabilities" => self.harnesses.list_capabilities().await,
            "listSkills" => self.harnesses.list_skills(),
            "readSkill" => self.harnesses.read_skill(text(&params, "id")?),
            "createSkill" => self.harnesses.create_skill(
                text(&params, "name")?, text(&params, "description")?, text(&params, "instructions")?,
            ),
            "importSkill" => {
                let (sender, receiver) = tokio::sync::oneshot::channel();
                app.dialog().file().set_title("Choose a skill folder containing SKILL.md").pick_folder(move |path| {
                    let _ = sender.send(path);
                });
                let selected = receiver.await.map_err(|e| e.to_string())?;
                match selected {
                    Some(path) => self.harnesses.import_skill(&path.into_path().map_err(|e| e.to_string())?),
                    None => Ok(json!({"id":null})),
                }
            }
            "sandboxStatus" => self.harnesses.sandbox_status().await,
            "prepareSandbox" => self.harnesses.prepare_sandbox().await,
            "cancelSandboxPrepare" => Ok(json!(self.harnesses.cancel_sandbox_prepare())),
            "listModels" => {
                self.harnesses
                    .list_models(
                        text(&params, "harness")?,
                        params["refresh"].as_bool().unwrap_or(false),
                    )
                    .await
            }
            "mcpStatus" => self.harnesses.mcp_status().await,
            "startRun" => {
                for key in ["runId", "chatId", "harness", "prompt", "cwd"] {
                    text(&params, key)?;
                }
                let app = app.clone();
                let run = params["runId"].clone();
                self.harnesses.start_run(
                    params,
                    Arc::new(move |event| {
                        if let Err(error) =
                            app.emit_to("main", "chatEvent", json!({"runId":run,"event":event}))
                        {
                            eprintln!("Cannot deliver run event: {error}");
                        }
                    }),
                )?;
                Ok(json!({"ok":true}))
            }
            "cancelRun" => {
                self.harnesses.cancel_run(text(&params, "runId")?);
                Ok(json!({"ok":true}))
            }
            "listChats" => self.chats.list(),
            "loadChat" => self.chats.load(text(&params, "chatId")?),
            "saveMessages" => Ok(
                json!({"ok":self.chats.save_messages(text(&params,"chatId")?,params["messages"].as_array().ok_or("Missing messages array")?)?}),
            ),
            "deleteChat" => {
                self.chats.delete(text(&params, "chatId")?)?;
                Ok(json!({"ok":true}))
            }
            "getSettings" => self.settings.load(),
            "saveSettings" => {
                if let Some(cwd) = params.get("cwd") {
                    if !cwd.is_null() && !cwd.is_string() {
                        return Err("Working folder must be a path or null".into());
                    }
                    self.workspace.set_root(cwd.as_str())?;
                }
                self.settings.save(&params)
            }
            "pickFolder" => {
                let current = self.settings.load()?;
                let mut dialog = app.dialog().file().set_title("Choose working folder");
                if let Some(path) = current["cwd"].as_str() {
                    dialog = dialog.set_directory(path);
                }
                let (sender, receiver) = tokio::sync::oneshot::channel();
                dialog.pick_folder(move |path| {
                    let _ = sender.send(path);
                });
                let selected = receiver.await.map_err(|e| e.to_string())?;
                let path = selected
                    .map(|p| p.into_path().map(|p| p.to_string_lossy().into_owned()))
                    .transpose()
                    .map_err(|e| e.to_string())?;
                Ok(json!({"path":path}))
            }
            "capabilities" => {
                #[cfg(target_os = "linux")]
                if let Ok(inspect) = which::which("gst-inspect-1.0") {
                    let available = tokio::process::Command::new(inspect)
                        .arg("autoaudiosink")
                        .stdout(std::process::Stdio::null())
                        .stderr(std::process::Stdio::null())
                        .status()
                        .await
                        .map(|s| s.success())
                        .unwrap_or(false);
                    if !available {
                        return Ok(
                            json!({"media":false,"mediaHint":"Install GStreamer's good plugins (gst-plugins-good) to play audio and video here."}),
                        );
                    }
                }
                Ok(json!({"media":true}))
            }
            "listDir" => self.workspace.list(text(&params, "path")?).await,
            "watchDir" => {
                self.workspace.watch_dir(text(&params, "path")?)?;
                Ok(json!({"ok":true}))
            }
            "fileServer" => self.workspace.file_server().await,
            "fsCreateFolder" | "fsCreateFile" | "fsRename" | "fsMove" | "fsCopy" | "fsTrash"
            | "fsCompress" | "fsExtract" => {
                Ok(match self.workspace.operation(method, &params).await {
                    Ok(value) => json!({"ok":true,"value":value}),
                    Err(error) => json!({"ok":false,"error":error}),
                })
            }
            "openPath" | "fsReveal" => {
                let absolute = self.workspace.absolute(text(&params, "path")?)?;
                let result = if method == "fsReveal" {
                    app.opener().reveal_item_in_dir(absolute)
                } else {
                    app.opener()
                        .open_path(absolute.to_string_lossy(), None::<&str>)
                };
                result.map_err(|e| e.to_string())?;
                Ok(json!({"ok":true}))
            }
            _ => Err(format!("Unknown desktop request: {method}")),
        }
    }
    fn dispose(&self) {
        self.harnesses.dispose();
        self.workspace.dispose();
    }
}

#[tauri::command]
async fn desktop_request(
    app: tauri::AppHandle,
    window: tauri::WebviewWindow,
    state: tauri::State<'_, Desktop>,
    method: String,
    params: Value,
) -> Result<Value, String> {
    if window.label() != "main" {
        return Err("Desktop requests are restricted to the main window".into());
    }
    state.request(&app, &method, params).await
}

pub fn run() {
    let context = tauri::generate_context!();
    #[cfg(unix)]
    if std::env::args_os().nth(1).is_some_and(|arg| arg == host::SUBCOMMAND) {
        let args: Vec<String> = std::env::args().skip(2).collect();
        let code = (|| -> Result<i32, String> {
            if args.len() < 2 {
                return Err("Usage: vulcanus-ui __bridge <socket> <capability> [args...]".into());
            }
            tokio::runtime::Builder::new_multi_thread().enable_all().build()
                .map_err(|e| e.to_string())?
                .block_on(host::bridge(std::path::Path::new(&args[0]), &args[1], args[2..].to_vec()))
                .map_err(|e| e.to_string())
        })();
        let code = match code {
            Ok(code) => code,
            Err(error) => {
                eprintln!("Host bridge: {error}");
                1
            }
        };
        std::process::exit(code);
    }
    if std::env::args_os().nth(1).is_some_and(|arg| arg == "sandbox") {
        let result = (|| -> Result<i32, String> {
            let data_dir = dirs::data_dir().ok_or("No application data directory")?
                .join(&context.config().identifier);
            let resource_dir = tauri::utils::platform::resource_dir(context.package_info(), &tauri::Env::default())
                .map_err(|e| e.to_string())?;
            tokio::runtime::Builder::new_multi_thread().enable_all().build()
                .map_err(|e| e.to_string())?
                .block_on(harness::sandbox_cli(data_dir, resource_dir, std::env::args_os().skip(2).collect()))
        })();
        let code = match result {
            Ok(code) => code,
            Err(error) => {
                eprintln!("Sandbox: {error}");
                1
            }
        };
        std::process::exit(code);
    }
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let data = app.path().app_data_dir()?;
            let legacy = dirs::data_dir()
                .ok_or("No application data directory")?
                .join("dev.vulcanus.desktop");
            settings::import_legacy(&data, &legacy).map_err(std::io::Error::other)?;
            let settings = Arc::new(settings::Settings::new(&data));
            let chats = Arc::new(
                store::Store::open(&data.join("vulcanus.db")).map_err(std::io::Error::other)?,
            );
            let handle = app.handle().clone();
            let workspace = workspace::Workspace::new(Arc::new(move |event| {
                if let Err(error) = handle.emit_to("main", "dirChanged", event) {
                    eprintln!("Cannot deliver directory event: {error}");
                }
            }));
            let saved = settings.load().map_err(std::io::Error::other)?;
            if let Err(error) = workspace.set_root(saved["cwd"].as_str()) {
                eprintln!("Saved working folder unavailable: {error}");
            }
            let harnesses = Arc::new(harness::HarnessManager::new(
                chats.clone(),
                settings.clone(),
                app.path().resource_dir()?,
            ));
            if let Err(error) = harnesses.start_host_supervisor() {
                eprintln!("Host capability supervisor: {error}");
            }
            harnesses.autoprepare_sandbox();
            app.manage(Desktop {
                settings,
                chats,
                harnesses,
                workspace,
            });
            println!("Vulcanus UI started");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![desktop_request])
        .build(context)
        .expect("Cannot start Vulcanus UI");
    app.run(|app, event| {
        if let tauri::RunEvent::Exit = event {
            app.state::<Desktop>().dispose();
        }
    });
}
