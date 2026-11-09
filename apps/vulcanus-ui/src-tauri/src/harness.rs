mod mappers;
mod mcp;
mod process;

use crate::{settings::Settings, store::Store};
use mappers::{optional, text, ClaudeMapper, CodexMapper, OpenCodeMapper};
use process::{capture, Environment, Rpc};
use serde_json::{json, Value};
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
    runs: Mutex<HashMap<String, CancellationToken>>,
    models: AsyncMutex<HashMap<String, ModelCache>>,
    codex: AsyncMutex<Option<Arc<Rpc>>>,
    claude_flags: OnceCell<ClaudeFlags>,
    shutdown: CancellationToken,
}
impl HarnessManager {
    pub fn new(store: Arc<Store>, settings: Arc<Settings>, resource_dir: PathBuf) -> Self {
        Self {
            store,
            settings,
            resource_dir,
            env: Environment::default(),
            runs: Mutex::new(HashMap::new()),
            models: AsyncMutex::new(HashMap::new()),
            codex: AsyncMutex::new(None),
            claude_flags: OnceCell::new(),
            shutdown: CancellationToken::new(),
        }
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
        Ok(mcp::discover(
            &self.env,
            &self.resource_dir,
            self.settings.data_dir(),
            cwd,
            &settings,
        )
        .await)
    }
    pub async fn list_capabilities(&self) -> Result<Value, String> {
        Ok(mcp::capabilities(&self.capabilities(None).await?))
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
        if let Err(error) = mcp::routing(&self.env, &servers, "").await {
            missing.push(format!("Router: {error}"));
        }
        Ok(if missing.is_empty() {
            json!({"available":true})
        } else {
            json!({"available":false,"reason":format!("Unavailable: {}",missing.join("; "))})
        })
    }
    pub fn start_run(self: &Arc<Self>, req: Value, emit: Emit) -> Result<(), String> {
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
            if let Some(server) = server.as_ref() {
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
            let cwd=text(&req,"cwd").to_owned();
            if !std::path::Path::new(&cwd).is_dir() {return Err(format!("Working folder not found: {cwd}"));}
            if cancel.is_cancelled() {return Ok(());}
            let mut session=self.store.begin_turn(&req)?;started=true;
            let servers=self.capabilities(Some(&cwd)).await?;
            if cancel.is_cancelled() {return Ok(());}
            let routing=mcp::routing(&self.env,&servers,&cwd).await?;let fingerprint=routing.fingerprint();
            let harness=text(&req,"harness").to_owned();
            if harness=="codex" && !text(&session,"sessionId").is_empty() && text(&session,"mcpFingerprint")!=fingerprint {
                session=json!({});self.store.update_session(&chat_id,&json!({"sessionId":null}))?;
                sink.event(json!({"type":"warning","message":"MCP capabilities changed; starting a new Codex session."}));
            }
            self.store.update_session(&chat_id,&json!({"mcpFingerprint":fingerprint}))?;
            if text(&session,"sessionId").is_empty() {
                let mut prompt=text(&req,"prompt").to_owned();
                for server in &servers {
                    if server.manifest.startup_context!=Some(true) || !server.enabled {continue;}
                    let Some(launch)=&server.launch else {sink.event(json!({"type":"warning","message":format!("{} startup context is unavailable; continuing without it.",server.manifest.name)}));continue;};
                    match mcp::startup(&self.env,launch,&cwd,&cancel).await {
                        Ok(context) if !context.trim().is_empty()=>prompt.push_str(&mcp::untrusted_context(&context)),
                        Ok(_)=>(),
                        Err(_) if cancel.is_cancelled()=>break,
                        Err(_)=>sink.event(json!({"type":"warning","message":format!("{} startup context could not be retrieved; continuing without it.",server.manifest.name)})),
                    }
                }
                req["prompt"]=json!(prompt);
            }
            if cancel.is_cancelled() {return Ok(());}
            let session_id=optional(&session,"sessionId");
            match harness.as_str() {
                "claude"=>{
                    let prepared=routing.prepare()?;
                    self.run_claude(&req,session_id.as_deref(),&prepared.selection,&cancel,&sink).await
                },
                "codex"=>self.run_codex(&req,session_id.as_deref(),&routing,&cancel,&sink).await,
                "opencode"=>{
                    let prepared=routing.prepare()?;
                    self.run_opencode(&req,session_id.as_deref(),&prepared.selection,&cancel,&sink).await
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
        command
            .args([
                "-p",
                "--input-format",
                "stream-json",
                "--output-format",
                "stream-json",
                "--verbose",
            ])
            .stdin(std::process::Stdio::piped())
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
        process::stream(command, input, cancel, |v| mapper.map(v), &|e| {
            sink.event(e)
        })
        .await
    }
    async fn opencode_models(&self) -> Result<Vec<Value>, String> {
        let bin = self.env.require("opencode").await?;
        let mut list = self.env.command(&bin).await;
        list.args(["api", "model.list"]);
        let mut default = self.env.command(&bin).await;
        default.args(["api", "model.default"]);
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
        process::stream(
            command,
            text(req, "prompt").into(),
            cancel,
            |v| mapper.map(v),
            &|e| sink.event(e),
        )
        .await
    }
    async fn connect_codex(&self, cancel: &CancellationToken) -> Result<Arc<Rpc>, String> {
        let mut slot = tokio::select! {biased;_=cancel.cancelled()=>return Err("Cancelled".into()),slot=self.codex.lock()=>slot};
        if let Some(server) = slot.as_ref() {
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
        let rpc = Rpc::spawn(command).await?;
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
        *slot = Some(rpc.clone());
        startup.armed = false;
        Ok(rpc)
    }
    async fn codex_models(&self) -> Result<Vec<Value>, String> {
        let rpc = self.connect_codex(&self.shutdown).await?;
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
        cancel: &CancellationToken,
        sink: &EventSink,
    ) -> Result<(), String> {
        let rpc = self.connect_codex(cancel).await?;
        let known = session.is_some_and(|id| rpc.threads.lock().unwrap().contains(id));
        let thread = if known {
            session.unwrap().to_owned()
        } else {
            let prepared = routing.prepare()?;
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
