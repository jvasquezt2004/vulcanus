mod mappers;
mod mcp;
mod process;

use crate::{sandbox::Sandbox, settings::Settings, skills::{Skills, Snapshot}, store::Store};
use mappers::{optional, text, ClaudeMapper, CodexMapper, OpenCodeMapper};
use process::{capture, Environment, Rpc};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::{
    io::BufReader,
    sync::{Mutex as AsyncMutex, OnceCell},
};
use tokio_util::sync::CancellationToken;

const HARNESSES: [(&str, &str); 3] = [
    ("claude", "Claude Code"),
    ("codex", "Codex"),
    ("opencode", "OpenCode"),
];
type Emit = Arc<dyn Fn(Value) + Send + Sync>;
struct ModelCache {
    at: Instant,
    models: Value,
}
#[derive(Clone, Copy)]
struct ClaudeFlags {
    partial: bool,
    thinking: bool,
}

/// Owns native CLI processes, account-reported catalogs, persisted sessions and runs.
/// The UI bridge only supplies requests and forwards normalized ChatEvent values.
pub struct HarnessManager {
    store: Arc<Store>,
    settings: Arc<Settings>,
    resource_dir: PathBuf,
    env: Environment,
    sandbox: Sandbox,
    skills: Skills,
    runs: Mutex<HashMap<String, CancellationToken>>,
    preparing: Mutex<Option<CancellationToken>>,
    models: AsyncMutex<HashMap<String, ModelCache>>,
    codex: AsyncMutex<HashMap<String, Arc<Rpc>>>,
    claude_flags: OnceCell<ClaudeFlags>,
    shutdown: CancellationToken,
    #[cfg(unix)]
    supervisor: Option<Arc<crate::host::Supervisor>>,
}
impl HarnessManager {
    pub fn new(store: Arc<Store>, settings: Arc<Settings>, resource_dir: PathBuf) -> Self {
        let sandbox = Sandbox::new(settings.data_dir().to_owned(), resource_dir.clone());
        let env = Environment::new(resource_dir.clone());
        let skills = Skills::new(&resource_dir, settings.data_dir());
        let shutdown = CancellationToken::new();
        #[cfg(unix)]
        let supervisor = Some(Arc::new(crate::host::Supervisor::new(
            settings.data_dir(),
            shutdown.child_token(),
        )));
        Self {
            store,
            settings,
            resource_dir,
            env,
            sandbox,
            skills,
            runs: Mutex::new(HashMap::new()),
            preparing: Mutex::new(None),
            models: AsyncMutex::new(HashMap::new()),
            codex: AsyncMutex::new(HashMap::new()),
            claude_flags: OnceCell::new(),
            shutdown,
            #[cfg(unix)]
            supervisor,
        }
    }

    #[cfg(unix)]
    fn bridge(&self) -> Option<(PathBuf, PathBuf, String)> {
        let supervisor = self.supervisor.as_ref()?;
        Some((
            crate::host::bridge_command().ok()?,
            supervisor.socket().to_owned(),
            crate::host::SUBCOMMAND.to_owned(),
        ))
    }
    #[cfg(not(unix))]
    fn bridge(&self) -> Option<(PathBuf, PathBuf, String)> {
        None
    }
    /// Start the host supervisor. Capabilities will be registered with it on discovery.
    #[cfg(unix)]
    pub fn start_host_supervisor(self: &Arc<Self>) -> Result<(), String> {
        if let Some(supervisor) = &self.supervisor {
            supervisor.start()?;
        }
        Ok(())
    }
    #[cfg(not(unix))]
    pub fn start_host_supervisor(self: &Arc<Self>) -> Result<(), String> {
        Ok(())
    }
    pub async fn sandbox_status(&self) -> Result<Value, String> {
        // Do not probe a half-built venv; the answer is simply "in progress".
        if crate::sandbox::ENFORCED && self.preparing.lock().unwrap().is_some() {
            return Ok(json!({"supported":true,"ready":false,"preparing":true,"reason":"Preparing the private Python runtime…"}));
        }
        self.sandbox.status(self.env.path().await).await
    }
    pub async fn prepare_sandbox(&self) -> Result<Value, String> {
        if !self.runs.lock().unwrap().is_empty() {
            return Err("Stop running turns before preparing the sandbox.".into());
        }
        let cancel = self.claim_prepare()?;
        self.finish_prepare(cancel, true).await
    }
    fn claim_prepare(&self) -> Result<CancellationToken, String> {
        let mut slot = self.preparing.lock().unwrap();
        if slot.is_some() {
            return Err("Sandbox preparation is already running.".into());
        }
        let cancel = self.shutdown.child_token();
        *slot = Some(cancel.clone());
        Ok(cancel)
    }
    /// `replace_servers`: stop persistent harness servers that may hold the runtime being replaced.
    /// Startup preparation has none yet, and must not disturb the first model discovery.
    async fn finish_prepare(&self, cancel: CancellationToken, replace_servers: bool) -> Result<Value, String> {
        let result = self.prepare_sandbox_inner(&cancel, replace_servers).await;
        *self.preparing.lock().unwrap() = None;
        result
    }
    /// Starts preparing the sandbox runtime in the background at launch. Idempotent: an
    /// already-prepared runtime is only re-verified. Failures stay visible through
    /// `sandbox_status` (and are not retried automatically).
    pub fn autoprepare_sandbox(self: &Arc<Self>) {
        if !crate::sandbox::ENFORCED {
            return;
        }
        // Claimed synchronously so the first status request already reports "preparing".
        let Ok(cancel) = self.claim_prepare() else { return };
        let this = self.clone();
        tauri::async_runtime::spawn(async move {
            if let Err(error) = this.finish_prepare(cancel, false).await {
                eprintln!("Sandbox preparation at startup: {error}");
            }
        });
    }
    async fn prepare_sandbox_inner(&self, cancel: &CancellationToken, replace_servers: bool) -> Result<Value, String> {
        if replace_servers {
            // Persistent Codex app-servers hold the runtime that preparation replaces.
            let servers: Vec<_> = self.codex.lock().await.drain().map(|(_, server)| server).collect();
            for server in servers {
                server.shutdown().await;
            }
            self.models.lock().await.clear();
        }
        let status = self.sandbox.prepare(self.env.path().await, cancel).await;
        // Discovery during preparation may have cached results from the old runtime.
        self.models.lock().await.clear();
        status
    }
    /// Returns whether a preparation was running.
    pub fn cancel_sandbox_prepare(&self) -> bool {
        match self.preparing.lock().unwrap().as_ref() {
            Some(token) => { token.cancel(); true }
            None => false,
        }
    }
    fn working_folder(&self) -> Result<Option<String>, String> {
        self.settings.load()?["cwd"].as_str()
            .map(|path| std::fs::canonicalize(path)
                .map(|path| path.to_string_lossy().into_owned())
                .map_err(|e| format!("Working folder unavailable: {e}")))
            .transpose()
    }
    async fn runtime_paths(&self, cwd: Option<&str>) -> Result<Vec<PathBuf>, String> {
        let servers = self.capabilities(cwd).await?;
        let mut paths = mcp::runtime_paths(
            servers.iter().filter(|s| s.enabled).filter_map(|s| s.launch.as_ref()),
        );
        if let Ok(routing) = mcp::routing(&self.env, &servers, cwd.unwrap_or(""), self.bridge()).await {
            paths.extend(routing.runtime_paths());
        }
        // The bridge stub is granted via launch.command above; also grant the
        // supervisor's socket directory so the sandbox can reach the host.
        #[cfg(unix)]
        if let Some(supervisor) = &self.supervisor {
            if let Some(dir) = supervisor.socket().parent() {
                paths.push(dir.to_owned());
            }
        }
        paths.sort();
        paths.dedup();
        Ok(paths)
    }
    async fn confine(
        &self,
        command: tokio::process::Command,
        harness: &str,
        cwd: Option<&str>,
    ) -> Result<tokio::process::Command, String> {
        let paths = self.runtime_paths(cwd).await?;
        self.confine_with_paths(command, harness, cwd, &paths).await
    }
    async fn confine_with_paths(
        &self,
        command: tokio::process::Command,
        harness: &str,
        cwd: Option<&str>,
        paths: &[PathBuf],
    ) -> Result<tokio::process::Command, String> {
        // Platforms without native confinement get the command back unchanged.
        self.sandbox.wrap(command, harness, cwd.map(std::path::Path::new), paths).await
    }
    async fn confine_with_skills(
        &self,
        command: tokio::process::Command,
        harness: &str,
        cwd: Option<&str>,
        paths: &[PathBuf],
        skills: &Snapshot,
    ) -> Result<tokio::process::Command, String> {
        self.sandbox.wrap_with_skills(command, harness, cwd.map(std::path::Path::new), paths, skills.path()).await
    }
    pub async fn list_harnesses(&self) -> Result<Value, String> {
        let (claude, codex, opencode) = tokio::join!(
            self.detect("claude", "Claude Code"),
            self.detect("codex", "Codex"),
            self.detect("opencode", "OpenCode")
        );
        Ok(json!([claude, codex, opencode]))
    }
    async fn detect(&self, id: &str, name: &str) -> Value {
        let Some(bin) = self.env.which(id).await else {
            return json!({"id":id,"name":name,"installed":false,"error":format!("`{id}` was not found on PATH")});
        };
        let mut command = self.env.command(bin).await;
        command.arg("--version");
        let mut out = json!({"id":id,"name":name,"installed":true});
        let command = match self.working_folder() {
            Ok(cwd) => self.confine(command, id, cwd.as_deref()).await,
            Err(error) => Err(error),
        };
        let command = match command {
            Ok(command) => command,
            Err(error) => {
                out["error"] = json!(error);
                return out;
            }
        };
        if let Ok(result) = capture(command, 10, &self.shutdown, None).await {
            if let Some(version) = version(&result.stdout) {
                out["version"] = json!(version);
            }
        }
        out
    }
    pub async fn list_models(&self, harness: &str, refresh: bool) -> Result<Value, String> {
        harness_name(harness)?;
        // Serializing probes also coalesces simultaneous catalog requests and avoids stale failures.
        let mut cache = self.models.lock().await;
        if !refresh {
            if let Some(entry) = cache.get(harness) {
                if entry.at.elapsed() < Duration::from_secs(300) {
                    return Ok(json!({"harness":harness,"models":entry.models}));
                }
            }
        }
        cache.remove(harness);
        let models = match harness {
            "claude" => self.claude_models().await?,
            "codex" => self.codex_models().await?,
            "opencode" => self.opencode_models().await?,
            _ => unreachable!(),
        };
        let models = Value::Array(models);
        cache.insert(
            harness.into(),
            ModelCache {
                at: Instant::now(),
                models: models.clone(),
            },
        );
        Ok(json!({"harness":harness,"models":models}))
    }
    async fn capabilities(&self, cwd: Option<&str>) -> Result<Vec<mcp::Server>, String> {
        let settings = self.settings.load()?;
        let servers = mcp::discover(
            &self.env,
            &self.resource_dir,
            self.settings.data_dir(),
            cwd,
            &settings,
            self.bridge(),
        )
        .await;
        #[cfg(unix)]
        if let (Some(supervisor), Some(cwd)) = (&self.supervisor, cwd) {
            for server in &servers {
                if let Some(launch) = &server.host_launch {
                    supervisor.register(&server.manifest.id, crate::host::HostLaunch {
                        command: PathBuf::from(&launch.command),
                        args: launch.args.clone(),
                        cwd: Some(PathBuf::from(cwd)),
                        env: launch.env.clone(),
                        // Memory is an MCP server kept between turns; CLIs run once per call.
                        warm: server.manifest.id == "memory",
                    });
                }
            }
        }
        Ok(servers)
    }
    pub async fn list_capabilities(&self) -> Result<Value, String> {
        Ok(mcp::capabilities(&self.capabilities(None).await?))
    }
    pub fn list_skills(&self) -> Result<Value, String> {
        self.skills.list(&self.settings.load()?)
    }
    pub fn read_skill(&self, id: &str) -> Result<Value, String> {
        self.skills.read(id, &self.settings.load()?)
    }
    pub fn create_skill(&self, name: &str, description: &str, instructions: &str) -> Result<Value, String> {
        Ok(json!({"id":self.skills.create(name, description, instructions)?}))
    }
    pub fn import_skill(&self, source: &std::path::Path) -> Result<Value, String> {
        Ok(json!({"id":self.skills.import(source)?}))
    }
    pub async fn mcp_status(&self) -> Result<Value, String> {
        let servers = self.capabilities(None).await?;
        let mut missing: Vec<_> = servers
            .iter()
            .filter(|s| s.enabled && s.launch.is_none())
            .map(|s| {
                format!(
                    "{}: {}",
                    s.manifest.name,
                    s.reason.as_deref().unwrap_or("not found")
                )
            })
            .collect();
        if let Err(error) = mcp::routing(&self.env, &servers, "", self.bridge()).await {
            missing.push(format!("Router: {error}"));
        }
        Ok(if missing.is_empty() {
            json!({"available":true})
        } else {
            json!({"available":false,"reason":format!("Unavailable: {}",missing.join("; "))})
        })
    }
    pub fn start_run(self: &Arc<Self>, req: Value, emit: Emit) -> Result<(), String> {
        // A run never starts without its capabilities: bring the bridge back if anything took it down.
        #[cfg(unix)]
        if let Some(supervisor) = &self.supervisor {
            supervisor.ensure_listening();
        }
        for field in ["runId", "chatId", "harness", "prompt", "cwd"] {
            if req.get(field).and_then(Value::as_str).is_none() {
                return Err(format!("Missing run field: {field}"));
            }
        }
        harness_name(text(&req, "harness"))?;
        let run_id = text(&req, "runId").to_owned();
        if run_id.is_empty() {
            return Err("Run id must not be empty".into());
        }
        let token = self.shutdown.child_token();
        {
            let mut runs = self.runs.lock().unwrap();
            if runs.contains_key(&run_id) {
                return Err(format!("Run already active: {run_id}"));
            }
            runs.insert(run_id, token.clone());
        }
        let manager = self.clone();
        tokio::spawn(async move {
            manager.execute(req, emit, token).await;
        });
        Ok(())
    }
    pub fn cancel_run(&self, run_id: &str) {
        if let Some(token) = self.runs.lock().unwrap().get(run_id) {
            token.cancel();
        }
    }
    pub fn dispose(&self) {
        self.shutdown.cancel();
        for token in self.runs.lock().unwrap().values() {
            token.cancel();
        }
        if let Ok(server) = self.codex.try_lock() {
            for server in server.values() {
                server.kill();
            }
        }
    }
    async fn execute(&self, mut req: Value, emit: Emit, cancel: CancellationToken) {
        let run_id = text(&req, "runId").to_owned();
        let chat_id = text(&req, "chatId").to_owned();
        let sink = EventSink {
            store: self.store.clone(),
            chat_id: chat_id.clone(),
            emit,
            state: Mutex::new(EventState::default()),
        };
        let mut started = false;
        let result=async {
            let cwd = std::fs::canonicalize(text(&req,"cwd"))
                .map_err(|e| format!("Working folder unavailable: {e}"))?;
            if !cwd.is_dir() {return Err(format!("Working folder is not a directory: {}", cwd.display()));}
            let cwd = cwd.to_string_lossy().into_owned();
            req["cwd"] = json!(cwd);
            if cancel.is_cancelled() {return Ok(());}
            let mut session=self.store.begin_turn(&req)?;started=true;
            let servers=self.capabilities(Some(&cwd)).await?;
            if cancel.is_cancelled() {return Ok(());}
            let routing=mcp::routing(&self.env,&servers,&cwd,self.bridge()).await?;
            #[cfg(unix)]
            if let (Some(supervisor), Some(launch)) = (&self.supervisor, routing.router_host()) {
                supervisor.register("vulcanus-router", crate::host::HostLaunch {
                    command: PathBuf::from(&launch.command),
                    args: launch.args.clone(),
                    cwd: Some(PathBuf::from(&cwd)),
                    env: launch.env.clone(),
                    warm: true,
                });
            }
            let mut paths = routing.runtime_paths();
            paths.extend(mcp::runtime_paths(servers.iter()
                .filter(|s| s.manifest.kind == mcp::Kind::Cli && s.enabled)
                .filter_map(|s| s.launch.as_ref())));
            paths.sort();
            paths.dedup();
            let cli_notice = mcp::cli_notice(&servers);
            // The bridge socket is per app process (`bridge-<pid>.sock`): a relaunch changes every
            // argv without changing what the agent can do, so fingerprints leave it out. The exact
            // notice is hashed separately to tell when a resumed session holds stale prefixes.
            let socket = self.bridge().map(|(_, socket, _)| socket.to_string_lossy().into_owned());
            let stable = |text: &str| without_socket(text, socket.as_deref());
            let cli_hash = format!("{:x}", Sha256::digest(stable(&cli_notice).as_bytes()));
            let cli_exact_hash = format!("{:x}", Sha256::digest(cli_notice.as_bytes()));
            let skills = self.skills.snapshot(&self.sandbox.skills_dir()?, &self.settings.load()?)?;
            let fingerprint = if crate::sandbox::ENFORCED {
                format!("{}:{}", crate::sandbox::FINGERPRINT, stable(&routing.fingerprint()))
            } else { stable(&routing.fingerprint()) };
            let harness=text(&req,"harness").to_owned();
            if !text(&session,"sessionId").is_empty() && cli_fingerprint(text(&session,"mcpFingerprint")) != Some(cli_hash.as_str()) {
                session=json!({});self.store.update_session(&chat_id,&json!({"sessionId":null}))?;
                sink.event(json!({"type":"warning","message":"Available CLI capabilities changed; starting a new harness session. Previous messages remain visible in this chat."}));
            }
            let previous_skills = skill_fingerprint(text(&session,"mcpFingerprint"));
            if !text(&session,"sessionId").is_empty() && previous_skills.is_some_and(|previous| previous != skills.fingerprint) {
                session=json!({});self.store.update_session(&chat_id,&json!({"sessionId":null}))?;
                sink.event(json!({"type":"warning","message":"Available skills changed; starting a new harness session. Previous messages remain visible in this chat."}));
            }
            let resumed_with_stale_prefixes = !text(&session,"sessionId").is_empty() && !cli_notice.is_empty()
                && cli_exact_fingerprint(text(&session,"mcpFingerprint")) != Some(cli_exact_hash.as_str());
            let fingerprint = format!("{fingerprint}:cli-exact-v1:{cli_exact_hash}:cli-v1:{cli_hash}:skills-v1:{}", skills.fingerprint);
            if crate::sandbox::ENFORCED && !text(&session,"sessionId").is_empty()
                && !text(&session,"mcpFingerprint").starts_with(&format!("{}:", crate::sandbox::FINGERPRINT)) {
                session=json!({});self.store.update_session(&chat_id,&json!({"sessionId":null}))?;
                sink.event(json!({"type":"warning","message":"Starting a private sandbox session; the previous host session is not imported."}));
            }
            if harness=="codex" && !text(&session,"sessionId").is_empty() && without_exact_cli(text(&session,"mcpFingerprint"))!=without_exact_cli(&fingerprint) {
                session=json!({});self.store.update_session(&chat_id,&json!({"sessionId":null}))?;
                sink.event(json!({"type":"warning","message":"MCP capabilities or skills changed; starting a new Codex session."}));
            }
            self.store.update_session(&chat_id,&json!({"mcpFingerprint":fingerprint}))?;
            if text(&session,"sessionId").is_empty() {
                let mut prompt=text(&req,"prompt").to_owned();
                if routing.has_router() {
                    prompt.push_str(mcp::TOOL_FIRST_NOTICE);
                }
                prompt.push_str(&cli_notice);
                prompt.push_str(&self.sandbox.agent_notice());
                for server in &servers {
                    if server.manifest.kind != mcp::Kind::Mcp || server.manifest.startup_context!=Some(true) || !server.enabled {continue;}
                    #[cfg(unix)]
                    let host_context = if let (Some(supervisor), Some(real)) = (&self.supervisor, &server.host_launch) {
                        let mut extra = real.args.clone();
                        extra.push("--startup-context".into());
                        Some(supervisor.run_once(&server.manifest.id, &extra, Duration::from_secs(5)).await)
                    } else { None };
                    #[cfg(not(unix))]
                    let host_context: Option<Result<String, String>> = None;
                    match host_context {
                        Some(Ok(context)) => {
                            if !context.trim().is_empty() { prompt.push_str(&mcp::untrusted_context(&context)); }
                        }
                        Some(Err(_)) => sink.event(json!({"type":"warning","message":format!("{} startup context could not be retrieved; continuing without it.",server.manifest.name)})),
                        None => {
                            let Some(launch)=&server.launch else {sink.event(json!({"type":"warning","message":format!("{} startup context is unavailable; continuing without it.",server.manifest.name)}));continue;};
                            let mut command = self.env.command(&launch.command).await;
                            command.args(&launch.args).arg("--startup-context").current_dir(&cwd);
                            let command = self.confine_with_paths(command, &harness, Some(&cwd), &paths).await?;
                            match mcp::startup(command,&cancel).await {
                                Ok(context) if !context.trim().is_empty()=>prompt.push_str(&mcp::untrusted_context(&context)),
                                Ok(_)=>(),
                                Err(_) if cancel.is_cancelled()=>break,
                                Err(_)=>sink.event(json!({"type":"warning","message":format!("{} startup context could not be retrieved; continuing without it.",server.manifest.name)})),
                            }
                        }
                    }
                }
                req["prompt"]=json!(prompt);
            } else if resumed_with_stale_prefixes {
                // Same capabilities, new invocation prefixes (the app restarted): the resumed agent
                // must stop using the ones from its first prompt.
                req["prompt"] = json!(format!("{}{}", text(&req,"prompt"), mcp::cli_update_notice(&servers)));
            }
            if cancel.is_cancelled() {return Ok(());}
            #[cfg(not(target_os = "linux"))]
            { req["prompt"] = json!(format!("{}{}", text(&req,"prompt"), skills.notice())); }
            let session_id=optional(&session,"sessionId");
            match harness.as_str() {
                "claude"=>{
                    let prepared=routing.prepare(&self.sandbox.config_dir()?)?;
                    self.run_claude(&req,session_id.as_deref(),&prepared.selection,&paths,&skills,&cancel,&sink).await
                },
                "codex"=>self.run_codex(&req,session_id.as_deref(),&routing,&paths,&skills,&cancel,&sink).await,
                "opencode"=>{
                    let prepared=routing.prepare(&self.sandbox.config_dir()?)?;
                    self.run_opencode(&req,session_id.as_deref(),&prepared.selection,&paths,&skills,&cancel,&sink).await
                },
                _=>unreachable!(),
            }
        }.await;
        let mut terminal = sink.terminal(result, cancel.is_cancelled());
        if started {
            let outcome = if cancel.is_cancelled() {
                "cancelled"
            } else if text(&terminal, "type") == "error" {
                "error"
            } else {
                "finished"
            };
            if let Err(error) = self.store.end_turn(
                &run_id,
                outcome,
                terminal.get("message").and_then(Value::as_str),
            ) {
                terminal = json!({"type":"error","message":error});
            }
        }
        // Remove the handle before delivering terminal, allowing immediate next-turn submission.
        self.runs.lock().unwrap().remove(&run_id);
        (sink.emit)(terminal);
    }
    async fn claude_models(&self) -> Result<Vec<Value>, String> {
        let bin = self.env.require("claude").await?;
        let mut command = self.env.command(bin).await;
        command.args([
            "-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose",
        ]);
        let cwd = self.working_folder()?;
        let mut command = self.confine(command, "claude", cwd.as_deref()).await?;
        command.stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null());
        let mut child = process::spawn_group(&mut command)?;
        let mut stdin = child.0.stdin.take().unwrap();
        let mut reader = BufReader::new(child.0.stdout.take().unwrap());
        let result = tokio::select! {
            biased;
            _=self.shutdown.cancelled()=>Err("Cancelled".into()),
            _=tokio::time::sleep(Duration::from_secs(25))=>Err("Claude Code model discovery timed out".into()),
            result=async {
                use tokio::io::AsyncWriteExt;
                stdin.write_all(b"{\"type\":\"control_request\",\"request_id\":\"models\",\"request\":{\"subtype\":\"initialize\"}}\n").await.map_err(|e|e.to_string())?;
                let mut bytes=vec![];
                while let Some(event)=process::read_line(&mut reader,&mut bytes).await? {
                    if event["type"]!="control_response" {continue;}
                    let response=&event["response"];
                    if response["subtype"]=="error" {return Err(optional(response,"error").unwrap_or_else(||"Claude Code rejected initialize".into()));}
                    let models=mappers::claude_models(&response["response"]["models"]);
                    return if models.is_empty() {Err("Claude Code reported no models".into())} else {Ok(models)};
                }
                Err("Claude Code exited before reporting its models".into())
            }=>result,
        };
        child.cleanup().await;
        result
    }
    async fn claude_flags(&self, cancel: &CancellationToken) -> Result<ClaudeFlags, String> {
        self.claude_flags
            .get_or_try_init(|| async {
                let bin = self.env.require("claude").await?;
                let mut help = self.env.command(&bin).await;
                help.args(["-p", "--help"]);
                let mut thinking = self.env.command(&bin).await;
                thinking.args(["-p", "--thinking-display", "__probe__", "x"]);
                let cwd = self.working_folder()?;
                let help = self.confine(help, "claude", cwd.as_deref()).await?;
                let thinking = self.confine(thinking, "claude", cwd.as_deref()).await?;
                let (help, thinking) = tokio::join!(
                    capture(help, 10, cancel, None),
                    capture(thinking, 10, cancel, None)
                );
                if cancel.is_cancelled() {
                    return Err("Cancelled".to_string());
                }
                let partial = help.is_ok_and(|r| r.stdout.contains("--include-partial-messages"));
                let probe = thinking
                    .map(|r| r.stdout + &r.stderr)
                    .unwrap_or_default()
                    .to_lowercase();
                Ok(ClaudeFlags {
                    partial,
                    thinking: !probe.contains("unknown option")
                        && ["summarized", "display", "invalid"]
                            .iter()
                            .any(|s| probe.contains(s)),
                })
            })
            .await
            .copied()
    }
    async fn run_claude(
        &self,
        req: &Value,
        session: Option<&str>,
        mcp: &mcp::Selection,
        paths: &[PathBuf],
        skills: &Snapshot,
        cancel: &CancellationToken,
        sink: &EventSink,
    ) -> Result<(), String> {
        let flags = self.claude_flags(cancel).await?;
        let bin = self.env.require("claude").await?;
        let mut command = self.env.command(bin).await;
        command
            .current_dir(text(req, "cwd"))
            .args([
                "-p",
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--verbose",
                "--permission-mode",
                "bypassPermissions",
                "--strict-mcp-config",
                "--mcp-config",
            ])
            .arg(mcp.claude().to_string());
        if flags.partial {
            command.arg("--include-partial-messages");
        }
        if flags.thinking {
            command.args(["--thinking-display", "summarized"]);
        }
        if let Some(model) = optional(req, "model").filter(|m| !m.is_empty() && m != "default") {
            command.args(["--model", &model]);
        }
        if let Some(effort) = optional(req, "effort").filter(|s| !s.is_empty()) {
            command.args(["--effort", &effort]);
        }
        if let Some(session) = session {
            command.args(["--resume", session]);
        }
        let input=json!({"type":"user","message":{"role":"user","content":[{"type":"text","text":req["prompt"]}]}}).to_string()+"\n";
        let mut mapper = ClaudeMapper::default();
        let command = self.confine_with_skills(command, "claude", Some(text(req, "cwd")), paths, skills).await?;
        process::stream(command, input, cancel, |v| mapper.map(v), &|e| {
            sink.event(e)
        })
        .await
    }
    async fn opencode_models(&self) -> Result<Vec<Value>, String> {
        let bin = self.env.require("opencode").await?;
        let api: &[&str] = &["api"];
        let mut list = self.env.command(&bin).await;
        list.args(api).arg("model.list");
        let mut default = self.env.command(&bin).await;
        default.args(api).arg("model.default");
        let cwd = self.working_folder()?;
        let list = self.confine(list, "opencode", cwd.as_deref()).await?;
        let default = self.confine(default, "opencode", cwd.as_deref()).await?;
        let (list, default) = tokio::join!(
            capture(list, 30, &self.shutdown, None),
            capture(default, 15, &self.shutdown, None)
        );
        let list = list?;
        if list.code != Some(0) {
            return Err(if list.stderr.trim().is_empty() {
                "`opencode api model.list` failed".into()
            } else {
                list.stderr.trim().into()
            });
        }
        let default = default
            .ok()
            .filter(|r| r.code == Some(0))
            .and_then(|r| serde_json::from_str::<Value>(&r.stdout).ok());
        let preferred = default.and_then(|v| {
            Some(format!(
                "{}/{}",
                v["data"]["providerID"].as_str()?,
                v["data"]["modelID"].as_str()?
            ))
        });
        let models = mappers::opencode_models(
            &serde_json::from_str::<Value>(&list.stdout).unwrap_or(Value::Null),
            preferred.as_deref(),
        );
        if models.is_empty() {
            return Err(
                "OpenCode has no enabled models. Connect a provider with `opencode auth`.".into(),
            );
        }
        Ok(models)
    }
    async fn run_opencode(
        &self,
        req: &Value,
        session: Option<&str>,
        mcp: &mcp::Selection,
        paths: &[PathBuf],
        skills: &Snapshot,
        cancel: &CancellationToken,
        sink: &EventSink,
    ) -> Result<(), String> {
        let bin = self.env.require("opencode").await?;
        let mut command = self.env.command(bin).await;
        command
            .current_dir(text(req, "cwd"))
            .args([
                "run",
                "--standalone",
                "--format",
                "json",
                "--thinking",
                "--auto",
            ])
            .env("OPENCODE_CONFIG_CONTENT", mcp.opencode().to_string());
        if let Some(model) = optional(req, "model").filter(|m| !m.is_empty()) {
            let model = match optional(req, "effort").filter(|e| !e.is_empty()) {
                Some(e) => format!("{model}#{e}"),
                None => model,
            };
            command.args(["-m", &model]);
        }
        if let Some(session) = session {
            command.args(["-s", session]);
        }
        let mut mapper = OpenCodeMapper::default();
        let command = self.confine_with_skills(command, "opencode", Some(text(req, "cwd")), paths, skills).await?;
        let result = process::stream(
            command,
            text(req, "prompt").into(),
            cancel,
            |v| mapper.map(v),
            &|e| sink.event(e),
        )
        .await;
        match result {
            // `opencode run` exits 1 after cancelling a form it cannot show, even when the turn
            // completed; the skipped form was already reported as a warning.
            Err(_) if mapper.exit_failure_is_only_cancelled_forms() => Ok(()),
            other => other,
        }
    }
    async fn connect_codex(&self, cancel: &CancellationToken, cwd: Option<&str>, paths: &[PathBuf], skills: Option<&Arc<Snapshot>>) -> Result<Arc<Rpc>, String> {
        let workspace = cwd.map(std::fs::canonicalize).transpose().map_err(|e| e.to_string())?;
        let key = serde_json::to_string(&(workspace, &paths, skills.map(|s| &s.fingerprint))).map_err(|e| e.to_string())?;
        let mut slot = tokio::select! {biased;_=cancel.cancelled()=>return Err("Cancelled".into()),slot=self.codex.lock()=>slot};
        if let Some(server) = slot.get(&key) {
            if !server.is_closed() {
                return Ok(server.clone());
            }
        }
        if self.shutdown.is_cancelled() {
            return Err("Cancelled".into());
        }
        let bin = self.env.require("codex").await?;
        let mut command = self.env.command(bin).await;
        command.arg("app-server");
        let command = match skills {
            Some(skills) => self.confine_with_skills(command, "codex", cwd, paths, skills).await?,
            None => self.confine_with_paths(command, "codex", cwd, paths).await?,
        };
        let rpc = Rpc::spawn(command).await?;
        *rpc.skills.lock().unwrap() = skills.cloned();
        let mut startup = RpcStartupGuard {
            rpc: rpc.clone(),
            armed: true,
        };
        let result = tokio::select! {biased;_=cancel.cancelled()=>Err("Cancelled".into()),result=rpc.request("initialize",json!({"clientInfo":{"name":"vulcanus-desktop","version":"0.0.1"}}))=>result};
        if let Err(error) = result {
            rpc.shutdown().await;
            return Err(error);
        }
        if let Err(error) = rpc.notify("initialized", None).await {
            rpc.shutdown().await;
            return Err(error);
        }
        slot.retain(|_, server| !server.is_closed());
        slot.insert(key, rpc.clone());
        startup.armed = false;
        Ok(rpc)
    }
    async fn codex_models(&self) -> Result<Vec<Value>, String> {
        let cwd = self.working_folder()?;
        let paths = self.runtime_paths(cwd.as_deref()).await?;
        let rpc = self.connect_codex(&self.shutdown, cwd.as_deref(), &paths, None).await?;
        let mut models = vec![];
        let mut cursor = None::<String>;
        loop {
            let params = cursor
                .as_ref()
                .map(|c| json!({"cursor":c}))
                .unwrap_or(json!({}));
            let page = tokio::select! {biased;_=self.shutdown.cancelled()=>return Err("Cancelled".into()),p=rpc.request("model/list",params)=>p?};
            models.extend(mappers::codex_models(&page));
            cursor = optional(&page, "nextCursor").filter(|s| !s.is_empty());
            if cursor.is_none() {
                break;
            }
        }
        if models.is_empty() {
            return Err("Codex reported no models. Sign in with `codex login`.".into());
        }
        Ok(models)
    }
    async fn run_codex(
        &self,
        req: &Value,
        session: Option<&str>,
        routing: &mcp::RoutingPlan,
        paths: &[PathBuf],
        skills: &Arc<Snapshot>,
        cancel: &CancellationToken,
        sink: &EventSink,
    ) -> Result<(), String> {
        let rpc = self.connect_codex(cancel, Some(text(req, "cwd")), paths, Some(skills)).await?;
        let known = session.is_some_and(|id| rpc.threads.lock().unwrap().contains(id));
        let thread = if known {
            session.unwrap().to_owned()
        } else {
            let prepared = routing.prepare(&self.sandbox.config_dir()?)?;
            if let Some(config) = &prepared.router_config {
                // Retain before sending: cancellation or a rejected/uncertain reply
                // does not establish that Codex has discarded the launch settings.
                rpc.router_configs.lock().unwrap().push(config.clone());
            }
            let mut settings = json!({"cwd":req["cwd"],"approvalPolicy":"never","sandbox":"danger-full-access","config":prepared.selection.codex()});
            if let Some(model) = optional(req, "model").filter(|s| !s.is_empty()) {
                settings["model"] = json!(model);
            }
            if let Some(id) = session {
                settings["threadId"] = json!(id);
                tokio::select! {biased;_=cancel.cancelled()=>return Ok(()),result=rpc.request("thread/resume",settings)=>{result?;}};
                rpc.threads.lock().unwrap().insert(id.into());
                id.to_owned()
            } else {
                let response = tokio::select! {biased;_=cancel.cancelled()=>return Ok(()),r=rpc.request("thread/start",settings)=>r?};
                let id = optional(&response["thread"], "id")
                    .filter(|s| !s.is_empty())
                    .ok_or_else(|| "Codex did not return a thread id".to_string())?;
                rpc.threads.lock().unwrap().insert(id.clone());
                sink.event(json!({"type":"session","sessionId":id}));
                id
            }
        };
        if cancel.is_cancelled() {
            return Ok(());
        }
        let mut subscription = rpc.subscribe();
        let mut mapper = CodexMapper::default();
        let mut params = json!({"threadId":thread,"input":[{"type":"text","text":req["prompt"],"text_elements":[]}],"cwd":req["cwd"],"approvalPolicy":"never"});
        for key in ["model", "effort"] {
            if let Some(value) = optional(req, key).filter(|s| !s.is_empty()) {
                params[key] = json!(value);
            }
        }
        let start = rpc.request("turn/start", params);
        tokio::pin!(start);
        let response = tokio::select! {
            biased;
            _=cancel.cancelled()=>match tokio::time::timeout(Duration::from_secs(2),&mut start).await {Ok(Ok(value))=>value,_=>{rpc.shutdown().await;return Ok(());}},
            response=&mut start=>response?,
        };
        let turn_id = optional(&response["turn"], "id");
        loop {
            tokio::select! {
                biased;
                _=cancel.cancelled()=>{
                    if let Some(id)=&turn_id {
                        let interrupt=rpc.request("turn/interrupt",json!({"threadId":thread,"turnId":id}));
                        if !matches!(tokio::time::timeout(Duration::from_secs(2),interrupt).await,Ok(Ok(_))) {rpc.shutdown().await;return Ok(());}
                        // Wait for completion so tools are stopped before reporting cancellation.
                        let stopped=tokio::time::timeout(Duration::from_secs(2),async {
                            loop {let Some(note)=subscription.rx.recv().await else {return;};if text(&note["params"],"threadId")==thread && text(&note,"method")=="turn/completed" {return;}}
                        }).await;
                        if stopped.is_err() {rpc.shutdown().await;}
                    } else {rpc.shutdown().await;}
                    return Ok(());
                }
                reason=rpc.closed()=>return Err(reason),
                note=subscription.rx.recv()=>{
                    let Some(note)=note else {return Err(rpc.closed().await);};
                    if text(&note["params"],"threadId")!=thread {continue;}
                    let events=mapper.map(text(&note,"method"),&note["params"]);
                    let terminal=events.iter().any(|e|matches!(text(e,"type"),"finish"|"error"));
                    for event in events {sink.event(event);}if terminal {return Ok(());}
                }
            }
        }
    }
}
impl Drop for HarnessManager {
    fn drop(&mut self) {
        self.dispose();
    }
}
struct RpcStartupGuard {
    rpc: Arc<Rpc>,
    armed: bool,
}
impl Drop for RpcStartupGuard {
    fn drop(&mut self) {
        if self.armed {
            self.rpc.kill();
        }
    }
}
fn skill_fingerprint(fingerprint: &str) -> Option<&str> {
    fingerprint.rsplit_once(":skills-v1:").map(|(_, skills)| skills)
}

/// `text` with the per-process bridge socket path replaced by a fixed placeholder.
fn without_socket(text: &str, socket: Option<&str>) -> String {
    match socket {
        Some(socket) if !socket.is_empty() => text.replace(socket, "<bridge-socket>"),
        _ => text.to_owned(),
    }
}

/// The exact-notice hash in a stored fingerprint (None for fingerprints written before it existed).
fn cli_exact_fingerprint(fingerprint: &str) -> Option<&str> {
    fingerprint.rsplit_once(":cli-exact-v1:")?.1.split_once(":cli-v1:").map(|(exact, _)| exact)
}

/// A fingerprint without its exact-notice part (which only says whether to re-send the prefixes).
fn without_exact_cli(fingerprint: &str) -> String {
    match fingerprint.rsplit_once(":cli-exact-v1:") {
        Some((head, rest)) => match rest.split_once(":cli-v1:") {
            Some((_, tail)) => format!("{head}:cli-v1:{tail}"),
            None => fingerprint.to_owned(),
        },
        None => fingerprint.to_owned(),
    }
}

fn cli_fingerprint(fingerprint: &str) -> Option<&str> {
    fingerprint.rsplit_once(":cli-v1:")?.1.split_once(":skills-v1:").map(|(cli, _)| cli)
}

fn harness_name(id: &str) -> Result<&'static str, String> {
    HARNESSES
        .iter()
        .find(|(key, _)| *key == id)
        .map(|(_, name)| *name)
        .ok_or_else(|| format!("Unknown harness: {id}"))
}
fn version(stdout: &str) -> Option<String> {
    let bytes = stdout.as_bytes();
    for start in 0..bytes.len() {
        if !bytes[start].is_ascii_digit() {
            continue;
        }
        let mut i = start;
        while i < bytes.len() && bytes[i].is_ascii_digit() {
            i += 1;
        }
        if bytes.get(i) != Some(&b'.') || !bytes.get(i + 1).is_some_and(u8::is_ascii_digit) {
            continue;
        }
        while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        return Some(stdout[start..i].into());
    }
    stdout
        .trim()
        .lines()
        .next()
        .filter(|s| !s.is_empty())
        .map(str::to_owned)
}

/// Headless access to the same private runtime used by the desktop, including login commands.
pub async fn sandbox_cli(
    data_dir: PathBuf,
    resource_dir: PathBuf,
    arguments: Vec<std::ffi::OsString>,
) -> Result<i32, String> {
    const USAGE: &str = "Usage: vulcanus-ui sandbox [--cwd PATH] <prepare|status|claude|codex|opencode|python> [ARGS...]";
    let mut arguments = arguments.into_iter();
    let mut action = arguments.next().ok_or(USAGE)?;
    if action == "--help" || action == "help" {
        println!("{USAGE}");
        return Ok(0);
    }
    let cwd = if action == "--cwd" {
        let cwd = arguments.next().ok_or("--cwd requires a directory")?;
        action = arguments.next().ok_or(USAGE)?;
        Some(PathBuf::from(cwd))
    } else {
        Settings::new(&data_dir).load()?["cwd"].as_str().map(PathBuf::from)
    };
    let action = action.to_str().ok_or("Sandbox command must be valid UTF-8")?;
    let env = Environment::new(resource_dir.clone());
    let sandbox = Sandbox::new(data_dir, resource_dir);
    let cancel = CancellationToken::new();
    let signal = cancel.clone();
    tokio::spawn(async move {
        if tokio::signal::ctrl_c().await.is_ok() {
            signal.cancel();
        }
    });
    if matches!(action, "prepare" | "status") {
        if arguments.next().is_some() {
            return Err(format!("{action} does not accept extra arguments"));
        }
        let status = if action == "prepare" {
            sandbox.prepare(env.path().await, &cancel).await?
        } else {
            sandbox.status(env.path().await).await?
        };
        println!("{}", serde_json::to_string_pretty(&status).map_err(|e| e.to_string())?);
        return Ok(if status["ready"] == true { 0 } else { 1 });
    }
    if !crate::sandbox::ENFORCED {
        return Err("The sandbox CLI needs native confinement (Linux); refusing to run this command unconfined. On macOS, use the native Vulcanus app's `sandbox` command.".into());
    }
    let mut command = if action == "python" {
        env.command("python").await
    } else {
        harness_name(action)?;
        env.command(env.require(action).await?).await
    };
    command.args(arguments);
    if let Some(cwd) = &cwd {
        command.current_dir(cwd);
    }
    let mut command = sandbox.wrap(command, action, cwd.as_deref(), &[]).await?;
    command.stdin(std::process::Stdio::inherit())
        .stdout(std::process::Stdio::inherit())
        .stderr(std::process::Stdio::inherit());
    let mut child = process::spawn_group(&mut command)?;
    let result = tokio::select! {
        biased;
        _ = cancel.cancelled() => Ok(130),
        result = child.0.wait() => result.map(|status| status.code().unwrap_or(1)).map_err(|e| e.to_string()),
    };
    child.cleanup().await;
    result
}
#[derive(Default)]
struct EventState {
    terminal: Option<Value>,
}
struct EventSink {
    store: Arc<Store>,
    chat_id: String,
    emit: Emit,
    state: Mutex<EventState>,
}
impl EventSink {
    fn event(&self, event: Value) {
        let mut state = self.state.lock().unwrap();
        if state.terminal.is_some() {
            return;
        }
        if matches!(text(&event, "type"), "finish" | "error") {
            state.terminal = Some(event);
            return;
        }
        if text(&event, "type") == "session" {
            if let Err(error) = self
                .store
                .update_session(&self.chat_id, &json!({"sessionId":event["sessionId"]}))
            {
                state.terminal = Some(json!({"type":"error","message":error}));
                return;
            }
        }
        drop(state);
        (self.emit)(event);
    }
    fn terminal(&self, result: Result<(), String>, cancelled: bool) -> Value {
        if cancelled {
            return json!({"type":"finish"});
        }
        let mut state = self.state.lock().unwrap();
        state.terminal.take().unwrap_or_else(|| match result {
            Ok(()) => json!({"type":"finish"}),
            Err(error) => json!({"type":"error","message":error}),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fingerprints_ignore_the_bridge_socket_and_keep_the_exact_notice_apart() {
        let notice = |socket: &str| format!(r#"[{{"argv":["/Vulcanus","__bridge","{socket}","ffmpef"]}}]"#);
        let (a, b) = ("/data/bridge/bridge-111.sock", "/data/bridge/bridge-222.sock");
        assert_ne!(notice(a), notice(b));
        assert_eq!(without_socket(&notice(a), Some(a)), without_socket(&notice(b), Some(b)));
        assert_eq!(without_socket("unchanged", None), "unchanged");
        let stored = "sb:plan:cli-exact-v1:raw:cli-v1:abc:skills-v1:def";
        assert_eq!(cli_exact_fingerprint(stored), Some("raw"));
        assert_eq!(cli_fingerprint(stored), Some("abc"));
        assert_eq!(skill_fingerprint(stored), Some("def"));
        assert_eq!(cli_exact_fingerprint("a:b:cli-v1:abc:skills-v1:def"), None);
        assert_eq!(without_exact_cli(stored), "sb:plan:cli-v1:abc:skills-v1:def");
        assert_eq!(without_exact_cli("old"), "old");
    }
    #[test]
    fn harness_version_formats_match_existing_clis() {
        assert_eq!(version("codex-cli 0.150.0\n"), Some("0.150.0".into()));
        assert_eq!(version("2.1.0 (Claude Code)"), Some("2.1.0".into()));
        assert_eq!(
            version("OpenCode development\nsecond line"),
            Some("OpenCode development".into())
        );
    }
    #[test]
    fn terminal_events_are_single_and_cancellation_is_quiet() {
        let temp = tempfile::tempdir().unwrap();
        let store = Arc::new(Store::open(&temp.path().join("chats.sqlite")).unwrap());
        let events = Arc::new(Mutex::new(vec![]));
        let received = events.clone();
        let sink = EventSink {
            store,
            chat_id: "c".into(),
            emit: Arc::new(move |e| received.lock().unwrap().push(e)),
            state: Mutex::new(EventState::default()),
        };
        sink.event(json!({"type":"text-delta","id":"p","delta":"one"}));
        sink.event(json!({"type":"error","message":"first"}));
        sink.event(json!({"type":"finish"}));
        sink.event(json!({"type":"text-delta","id":"p","delta":"late"}));
        assert_eq!(events.lock().unwrap().len(), 1);
        assert_eq!(
            sink.terminal(Err("second".into()), false),
            json!({"type":"error","message":"first"})
        );
        sink.event(json!({"type":"error","message":"killed"}));
        assert_eq!(
            sink.terminal(Err("killed".into()), true),
            json!({"type":"finish"})
        );
    }
}
