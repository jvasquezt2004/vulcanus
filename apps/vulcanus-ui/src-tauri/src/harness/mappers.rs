use serde_json::{json, Value};
use std::collections::{HashMap, HashSet};

pub(super) fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}
pub(super) fn array(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or(&[])
}
pub(super) fn optional(v: &Value, key: &str) -> Option<String> {
    v.get(key).and_then(Value::as_str).map(str::to_owned)
}
pub(super) fn effort(id: &str, description: Option<&str>) -> Value {
    let label = match id {
        "none" => "None".into(),
        "minimal" => "Minimal".into(),
        "low" => "Low".into(),
        "medium" => "Medium".into(),
        "high" => "High".into(),
        "xhigh" => "Extra high".into(),
        "max" => "Max".into(),
        "ultra" => "Ultra".into(),
        _ => {
            let mut chars = id.chars();
            chars
                .next()
                .map(|c| c.to_uppercase().collect::<String>() + chars.as_str())
                .unwrap_or_default()
        }
    };
    let mut out = json!({"id":id,"label":label});
    if let Some(d) = description {
        out["description"] = json!(d);
    }
    out
}

#[derive(Default)]
struct Tracker {
    calls: HashSet<String>,
    streamed: HashSet<String>,
    texts: HashMap<String, String>,
    results: HashSet<String>,
    complete: HashSet<String>,
}
impl Tracker {
    fn call(&mut self, id: &str, name: &str, input: Value) -> Vec<Value> {
        if !self.calls.insert(id.into()) {
            return vec![];
        }
        vec![json!({"type":"tool-call","id":id,"name":name,"input":input})]
    }
    fn result(&mut self, event: Value) -> Vec<Value> {
        if self.results.insert(text(&event, "id").into()) {
            vec![event]
        } else {
            vec![]
        }
    }
    fn growth(&mut self, id: &str, value: &str) -> String {
        let previous = self
            .texts
            .insert(id.into(), value.into())
            .unwrap_or_default();
        value.strip_prefix(&previous).unwrap_or(value).into()
    }
}
struct Block {
    kind: String,
    id: String,
    name: String,
    input: String,
}
#[derive(Default)]
pub(super) struct ClaudeMapper {
    tracker: Tracker,
    blocks: HashMap<i64, Block>,
    message: String,
}
impl ClaudeMapper {
    pub fn map(&mut self, event: &Value) -> Vec<Value> {
        if event
            .get("parent_tool_use_id")
            .is_some_and(|v| !v.is_null() && v != false && v != "")
        {
            return vec![];
        }
        match text(event, "type") {
            "system"
                if text(event, "subtype") == "init" && !text(event, "session_id").is_empty() =>
            {
                vec![json!({"type":"session","sessionId":event["session_id"]})]
            }
            "stream_event" => self.stream(&event["event"]),
            "assistant" => {
                let message = &event["message"];
                let id = text(message, "id");
                let streamed = self.tracker.streamed.contains(id);
                let mut out = vec![];
                for (index, block) in array(&message["content"]).iter().enumerate() {
                    let fallback = format!("{id}:{index}");
                    match text(block,"type") {
                        "tool_use" => out.extend(self.tracker.call(optional(block,"id").as_deref().unwrap_or(&fallback), optional(block,"name").as_deref().unwrap_or("tool"), block.get("input").cloned().unwrap_or(json!({})))),
                        "text" if !streamed && !text(block,"text").is_empty() => out.push(json!({"type":"text-delta","id":fallback,"delta":block["text"]})),
                        "thinking" if !streamed && !text(block,"thinking").is_empty() => out.push(json!({"type":"reasoning-delta","id":fallback,"delta":block["thinking"]})),
                        _ => (),
                    }
                }
                out
            }
            "user" => {
                let mut out = vec![];
                for block in array(&event["message"]["content"]) {
                    let id = text(block, "tool_use_id");
                    if text(block, "type") != "tool_result" || id.is_empty() {
                        continue;
                    }
                    let content = &block["content"];
                    let output = content.as_str().map(str::to_owned).unwrap_or_else(|| {
                        array(content)
                            .iter()
                            .filter_map(|p| p.get("text").and_then(Value::as_str))
                            .filter(|p| !p.is_empty())
                            .collect::<Vec<_>>()
                            .join("\n")
                    });
                    out.extend(self.tracker.result(json!({"type":"tool-result","id":id,"output":output,"isError":block["is_error"]==true})));
                }
                out
            }
            "result" => {
                let subtype = text(event, "subtype");
                if event["is_error"] != true && (subtype.is_empty() || subtype == "success") {
                    return vec![json!({"type":"finish"})];
                }
                let detail = optional(event, "result").unwrap_or_else(|| {
                    array(&event["errors"])
                        .iter()
                        .map(|e| {
                            e.as_str()
                                .map(str::to_owned)
                                .unwrap_or_else(|| e.to_string())
                        })
                        .collect::<Vec<_>>()
                        .join("\n")
                });
                vec![
                    json!({"type":"error","message":if detail.is_empty() {format!("Claude Code ended with {subtype}")} else {detail}}),
                ]
            }
            _ => vec![],
        }
    }
    fn stream(&mut self, event: &Value) -> Vec<Value> {
        let index = event["index"].as_i64().unwrap_or(-1);
        match text(event, "type") {
            "message_start" => {
                if let Some(id) = optional(&event["message"], "id") {
                    self.message = id;
                }
                self.tracker.streamed.insert(self.message.clone());
                self.blocks.clear();
            }
            "content_block_start" => {
                let b = &event["content_block"];
                let kind = text(b, "type");
                if ["text", "thinking", "tool_use"].contains(&kind) {
                    self.blocks.insert(
                        index,
                        Block {
                            kind: kind.into(),
                            id: if kind == "tool_use" {
                                optional(b, "id")
                                    .unwrap_or_else(|| format!("{}:{index}", self.message))
                            } else {
                                format!("{}:{index}", self.message)
                            },
                            name: optional(b, "name").unwrap_or_else(|| "tool".into()),
                            input: String::new(),
                        },
                    );
                }
            }
            "content_block_delta" => {
                if let Some(b) = self.blocks.get_mut(&index) {
                    let d = &event["delta"];
                    match (b.kind.as_str(), text(d, "type")) {
                        ("text", "text_delta") if !text(d, "text").is_empty() => {
                            return vec![json!({"type":"text-delta","id":b.id,"delta":d["text"]})]
                        }
                        ("thinking", "thinking_delta") if !text(d, "thinking").is_empty() => {
                            return vec![
                                json!({"type":"reasoning-delta","id":b.id,"delta":d["thinking"]}),
                            ]
                        }
                        ("tool_use", "input_json_delta") => {
                            b.input.push_str(text(d, "partial_json"))
                        }
                        _ => (),
                    }
                }
            }
            "content_block_stop" => {
                if let Some(b) = self.blocks.get(&index) {
                    if b.kind == "tool_use" {
                        let input = if b.input.is_empty() {
                            json!({})
                        } else {
                            serde_json::from_str(&b.input)
                                .unwrap_or_else(|_| json!({"raw":b.input}))
                        };
                        return self.tracker.call(&b.id, &b.name, input);
                    }
                }
            }
            _ => (),
        }
        vec![]
    }
}

#[derive(Default)]
pub(super) struct CodexMapper {
    tracker: Tracker,
}
impl CodexMapper {
    pub fn map(&mut self, method: &str, params: &Value) -> Vec<Value> {
        match method {
            "item/agentMessage/delta"
            | "item/reasoning/summaryTextDelta"
            | "item/reasoning/textDelta" => {
                let id = text(params, "itemId");
                let delta = text(params, "delta");
                if id.is_empty() || delta.is_empty() {
                    return vec![];
                }
                self.tracker.streamed.insert(id.into());
                vec![
                    json!({"type":if method == "item/agentMessage/delta" {"text-delta"} else {"reasoning-delta"},"id":id,"delta":delta}),
                ]
            }
            "item/started" => codex_call(&params["item"])
                .map(|(id, name, input)| self.tracker.call(&id, &name, input))
                .unwrap_or_default(),
            "item/completed" => {
                let item = &params["item"];
                let id = text(item, "id");
                if id.is_empty() || !self.tracker.complete.insert(id.into()) {
                    return vec![];
                }
                let kind = text(item, "type");
                if kind == "agentMessage" || kind == "reasoning" {
                    if self.tracker.streamed.contains(id) {
                        return vec![];
                    }
                    let value = if kind == "agentMessage" {
                        text(item, "text").into()
                    } else {
                        array(&item["summary"])
                            .iter()
                            .chain(array(&item["content"]))
                            .filter_map(Value::as_str)
                            .collect::<Vec<_>>()
                            .join("\n\n")
                    };
                    return if value.is_empty() {
                        vec![]
                    } else {
                        vec![
                            json!({"type":if kind == "agentMessage" {"text-delta"} else {"reasoning-delta"},"id":id,"delta":value}),
                        ]
                    };
                }
                let Some((id, name, input)) = codex_call(item) else {
                    return vec![];
                };
                let mut out = self.tracker.call(&id, &name, input);
                out.extend(self.tracker.result(codex_result(&id, item)));
                out
            }
            "turn/completed" => {
                if params["turn"]["status"] == "failed" {
                    vec![
                        json!({"type":"error","message":optional(&params["turn"]["error"],"message").unwrap_or_else(||"The Codex turn failed".into())}),
                    ]
                } else {
                    vec![json!({"type":"finish"})]
                }
            }
            _ => vec![],
        }
    }
}
fn codex_call(item: &Value) -> Option<(String, String, Value)> {
    let id = optional(item, "id")?;
    let (name, input) = match text(item, "type") {
        "commandExecution" => ("shell".into(), json!({"command":item["command"]})),
        "fileChange" => ("apply_patch".into(), json!({"changes":item["changes"]})),
        "mcpToolCall" => (
            format!(
                "{}.{}",
                optional(item, "server").as_deref().unwrap_or("mcp"),
                optional(item, "tool").as_deref().unwrap_or("tool")
            ),
            item.get("arguments").cloned().unwrap_or(json!({})),
        ),
        "dynamicToolCall" => (
            optional(item, "tool").unwrap_or_else(|| "tool".into()),
            item.get("arguments").cloned().unwrap_or(json!({})),
        ),
        "webSearch" => ("web_search".into(), json!({"query":item["query"]})),
        _ => return None,
    };
    Some((id, name, input))
}
fn codex_result(id: &str, item: &Value) -> Value {
    let failed = item["status"] == "failed" || item["status"] == "declined";
    let (output, error) = match text(item, "type") {
        "commandExecution" => (
            json!(text(item, "aggregatedOutput")),
            failed || item["exitCode"].as_i64().is_some_and(|n| n != 0),
        ),
        "mcpToolCall" => {
            let error = optional(&item["error"], "message");
            let output = error.clone().unwrap_or_else(|| {
                array(&item["result"]["content"])
                    .iter()
                    .map(|p| optional(p, "text").unwrap_or_else(|| p.to_string()))
                    .collect::<Vec<_>>()
                    .join("\n")
            });
            (json!(output), error.is_some() || item["status"] == "failed")
        }
        "fileChange" => (item.get("changes").cloned().unwrap_or(json!("")), failed),
        _ => (
            item.get("contentItems")
                .filter(|value| !value.is_null())
                .or_else(|| item.get("result"))
                .filter(|value| !value.is_null())
                .cloned()
                .unwrap_or(json!("")),
            item["success"] == false || item["status"] == "failed",
        ),
    };
    json!({"type":"tool-result","id":id,"output":output,"isError":error})
}

/// How `opencode run` reports a form it cancelled (it cannot show one): the run carries on, but it
/// still exits 1 at the end.
const CANCELLED_FORM: &str = "Cancelled a request for input this run cannot answer";

#[derive(Default)]
pub(super) struct OpenCodeMapper {
    tracker: Tracker,
    session_sent: bool,
    parts: usize,
    /// Whether the agent wrote any reply text.
    answered: bool,
    /// Errors other than cancelled forms.
    failures: usize,
    /// Forms OpenCode cancelled (reported as warnings).
    cancelled_forms: usize,
}
impl OpenCodeMapper {
    /// True when the only thing wrong with a non-zero exit is a cancelled form, after a reply.
    pub fn exit_failure_is_only_cancelled_forms(&self) -> bool {
        self.answered && self.failures == 0 && self.cancelled_forms > 0
    }

    pub fn map(&mut self, event: &Value) -> Vec<Value> {
        let mut out = vec![];
        let session = text(event, "sessionID");
        if !session.is_empty() && !self.session_sent {
            self.session_sent = true;
            out.push(json!({"type":"session","sessionId":session}));
        }
        let part = &event["part"];
        let kind = text(event, "type");
        match kind {
            "text" | "reasoning" => {
                let id = optional(part,"id").unwrap_or_else(||{let id=format!("{kind}:{}",self.parts);self.parts+=1;id});
                let delta = self.tracker.growth(&id,text(part,"text"));
                if !delta.is_empty() {
                    if kind == "text" { self.answered = true; }
                    out.push(json!({"type":if kind=="text" {"text-delta"} else {"reasoning-delta"},"id":id,"delta":delta}));
                }
            }
            "tool_use" => {
                let id = optional(part,"id").or_else(||optional(part,"partID")).unwrap_or_else(||{let id=format!("tool:{}",self.parts);self.parts+=1;id});
                let state=&part["state"];
                out.extend(self.tracker.call(&id,optional(part,"tool").as_deref().unwrap_or("tool"),state.get("input").cloned().unwrap_or(json!({}))));
                if state["status"] == "completed" || state["status"] == "error" {
                    let output = state.get("output")
                        .filter(|value| !value.is_null())
                        .or_else(|| state.get("error"))
                        .filter(|value| !value.is_null())
                        .cloned()
                        .unwrap_or(json!(""));
                    out.extend(self.tracker.result(json!({"type":"tool-result","id":id,"output":output,"isError":state["status"]=="error"})));
                }
            }
            "error" => {
                let message = optional(&event["error"]["data"],"message").or_else(||optional(&event["error"],"message")).or_else(||optional(&event["error"],"name")).or_else(||optional(event,"message")).unwrap_or_else(||"OpenCode reported an error".into());
                if let Some(rest) = message.strip_prefix(CANCELLED_FORM) {
                    self.cancelled_forms += 1;
                    let what = rest.trim_start_matches([':', ' ']);
                    let what = if what.is_empty() { String::new() } else { format!(" ({what})") };
                    out.push(json!({"type":"warning","message":format!("OpenCode skipped a request for input it cannot ask during a run{what}; the turn went on without it.")}));
                } else {
                    self.failures += 1;
                    out.push(json!({"type":"error","message":message}));
                }
            }
            _ => (),
        };
        out
    }
}

pub(super) fn claude_models(payload: &Value) -> Vec<Value> {
    array(payload).iter().filter_map(|m| {
        let id=optional(m,"value")?;
        let efforts=if m["supportsEffort"]==true {array(&m["supportedEffortLevels"]).iter().filter_map(Value::as_str).map(|e|effort(e,None)).collect()} else {Vec::new()};
        let mut model=json!({"id":id,"label":optional(m,"displayName").as_deref().unwrap_or(&id),"efforts":efforts,"isDefault":id=="default"});
        if let Some(d)=optional(m,"description") {model["description"]=json!(d);};Some(model)
    }).collect()
}
pub(super) fn codex_models(payload: &Value) -> Vec<Value> {
    array(&payload["data"]).iter().filter_map(|m| {
        if m["hidden"]==true {return None;}
        let id=optional(m,"id").or_else(||optional(m,"model"))?;
        let efforts:Vec<_>=array(&m["supportedReasoningEfforts"]).iter().filter_map(|e|Some(effort(e.get("reasoningEffort")?.as_str()?,e.get("description").and_then(Value::as_str)))).collect();
        let mut model=json!({"id":id,"label":optional(m,"displayName").as_deref().unwrap_or(&id),"efforts":efforts,"isDefault":m["isDefault"]==true});
        for (key,src) in [("description","description"),("defaultEffort","defaultReasoningEffort")] {if let Some(v)=optional(m,src) {model[key]=json!(v);}}
        Some(model)
    }).collect()
}
pub(super) fn opencode_models(payload: &Value, default: Option<&str>) -> Vec<Value> {
    array(&payload["data"]).iter().filter_map(|m| {
        let provider=m.get("providerID")?.as_str()?;let model=m.get("modelID")?.as_str()?;
        if m["enabled"]==false || m.get("status").and_then(Value::as_str).is_some_and(|s|!s.is_empty() && s!="active") {return None;}
        let id=format!("{provider}/{model}");
        let efforts:Vec<_>=array(&m["variants"]).iter().filter_map(|v|Some(effort(v.get("id")?.as_str()?,None))).collect();
        Some(json!({"id":id,"label":optional(m,"name").as_deref().unwrap_or(model),"group":provider,"efforts":efforts,"isDefault":default==Some(id.as_str())}))
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn claude_stream_and_complete_are_not_repeated() {
        let mut m = ClaudeMapper::default();
        m.map(
            &json!({"type":"stream_event","event":{"type":"message_start","message":{"id":"m"}}}),
        );
        m.map(&json!({"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"thinking"}}}));
        assert_eq!(m.map(&json!({"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"plan"}}})),vec![json!({"type":"reasoning-delta","id":"m:0","delta":"plan"})]);
        assert!(m.map(&json!({"type":"assistant","message":{"id":"m","content":[{"type":"thinking","thinking":"plan"}]}})).is_empty());
        assert!(m.map(&json!({"type":"assistant","parent_tool_use_id":"sub","message":{"id":"s","content":[{"type":"text","text":"hidden"}]}})).is_empty());
    }
    #[test]
    fn claude_preserves_distinct_blocks_with_the_same_message_id() {
        let mut mapper = ClaudeMapper::default();
        let thinking = json!({"type":"assistant","message":{"id":"m","content":[{"type":"thinking","thinking":"plan"}]}});
        let text = json!({"type":"assistant","message":{"id":"m","content":[{"type":"text","text":"answer"}]}});
        let tool = json!({"type":"assistant","message":{"id":"m","content":[{"type":"tool_use","id":"tool","name":"Read","input":{"path":"notes.txt"}}]}});
        assert_eq!(
            mapper.map(&thinking),
            vec![json!({"type":"reasoning-delta","id":"m:0","delta":"plan"})]
        );
        assert_eq!(
            mapper.map(&text),
            vec![json!({"type":"text-delta","id":"m:0","delta":"answer"})]
        );
        assert_eq!(
            mapper.map(&tool),
            vec![
                json!({"type":"tool-call","id":"tool","name":"Read","input":{"path":"notes.txt"}})
            ]
        );
        assert!(mapper.map(&tool).is_empty());
    }
    #[test]
    fn malformed_claude_tool_input_survives() {
        let mut m = ClaudeMapper::default();
        m.map(&json!({"type":"stream_event","event":{"type":"content_block_start","index":0,"content_block":{"type":"tool_use","id":"t","name":"Edit"}}}));
        m.map(&json!({"type":"stream_event","event":{"type":"content_block_delta","index":0,"delta":{"type":"input_json_delta","partial_json":"{bad"}}}));
        assert_eq!(
            m.map(&json!({"type":"stream_event","event":{"type":"content_block_stop","index":0}})),
            vec![json!({"type":"tool-call","id":"t","name":"Edit","input":{"raw":"{bad"}})]
        );
    }
    #[test]
    fn codex_completion_preserves_tools_without_duplicate_calls() {
        let mut m = CodexMapper::default();
        let p = json!({"item":{"id":"t","type":"commandExecution","command":"ls","exitCode":2,"aggregatedOutput":"denied"}});
        assert_eq!(m.map("item/started", &p).len(), 1);
        assert!(m.map("item/started", &p).is_empty());
        assert_eq!(
            m.map("item/completed", &p),
            vec![json!({"type":"tool-result","id":"t","output":"denied","isError":true})]
        );
        assert!(m.map("item/completed", &p).is_empty());
        m.map(
            "item/reasoning/summaryTextDelta",
            &json!({"itemId":"r","delta":"plan"}),
        );
        assert!(m
            .map(
                "item/completed",
                &json!({"item":{"id":"r","type":"reasoning","summary":["plan"]}})
            )
            .is_empty());
    }
    #[test]
    fn codex_tool_results_skip_null_but_preserve_non_null_values() {
        for (primary, fallback, expected) in [
            (Value::Null, json!("answer"), json!("answer")),
            (json!(""), json!("fallback"), json!("")),
            (json!(false), json!("fallback"), json!(false)),
            (json!([]), json!("fallback"), json!([])),
            (Value::Null, Value::Null, json!("")),
        ] {
            let mut mapper = CodexMapper::default();
            let item = json!({"item":{"id":"tool","type":"dynamicToolCall","tool":"demo","arguments":{},"contentItems":primary,"result":fallback,"success":true}});
            assert_eq!(
                mapper.map("item/completed", &item),
                vec![
                    json!({"type":"tool-call","id":"tool","name":"demo","input":{}}),
                    json!({"type":"tool-result","id":"tool","output":expected,"isError":false}),
                ]
            );
        }
    }
    #[test]
    fn opencode_tool_results_skip_null_but_preserve_non_null_values() {
        for (primary, fallback, expected) in [
            (
                Value::Null,
                json!("permission denied"),
                json!("permission denied"),
            ),
            (json!(""), json!("fallback"), json!("")),
            (json!(false), json!("fallback"), json!(false)),
            (json!([]), json!("fallback"), json!([])),
            (Value::Null, Value::Null, json!("")),
        ] {
            let mut mapper = OpenCodeMapper::default();
            let event = json!({"type":"tool_use","part":{"id":"tool","tool":"read","state":{"status":"error","output":primary,"error":fallback}}});
            assert_eq!(
                mapper.map(&event),
                vec![
                    json!({"type":"tool-call","id":"tool","name":"read","input":{}}),
                    json!({"type":"tool-result","id":"tool","output":expected,"isError":true}),
                ]
            );
        }
    }
    #[test]
    fn opencode_cancelled_forms_are_warnings_not_failures() {
        let mut m = OpenCodeMapper::default();
        m.map(&json!({"type":"text","sessionID":"s","part":{"id":"p","text":"Done."}}));
        assert_eq!(
            m.map(&json!({"type":"error","message":"Cancelled a request for input this run cannot answer: Web Search"})),
            vec![json!({"type":"warning","message":"OpenCode skipped a request for input it cannot ask during a run (Web Search); the turn went on without it."})]
        );
        assert!(m.exit_failure_is_only_cancelled_forms());
        assert_eq!(
            m.map(&json!({"type":"error","error":{"name":"ProviderError"}})),
            vec![json!({"type":"error","message":"ProviderError"})]
        );
        assert!(!m.exit_failure_is_only_cancelled_forms());
        let mut silent = OpenCodeMapper::default();
        silent.map(&json!({"type":"error","message":"Cancelled a request for input this run cannot answer: Login"}));
        assert!(!silent.exit_failure_is_only_cancelled_forms());
    }
    #[test]
    fn opencode_growth_and_tool_results_deduplicate() {
        let mut m = OpenCodeMapper::default();
        assert_eq!(
            m.map(&json!({"type":"text","sessionID":"s","part":{"id":"p","text":"Hel"}}))
                .len(),
            2
        );
        assert_eq!(
            m.map(&json!({"type":"text","sessionID":"s","part":{"id":"p","text":"Hello"}})),
            vec![json!({"type":"text-delta","id":"p","delta":"lo"})]
        );
        assert!(m
            .map(&json!({"type":"text","part":{"id":"p","text":"Hello"}}))
            .is_empty());
        let tool = json!({"type":"tool_use","part":{"id":"t","tool":"bash","state":{"status":"completed","input":{},"output":"ok"}}});
        assert_eq!(m.map(&tool).len(), 2);
        assert!(m.map(&tool).is_empty());
    }
    #[test]
    fn model_catalogs_use_live_efforts_and_filter_unavailable_models() {
        let c = claude_models(
            &json!([{"value":"default","supportsEffort":true,"supportedEffortLevels":["low","xhigh"]},{"value":"fast","supportedEffortLevels":["high"]}]),
        );
        assert_eq!(c[0]["efforts"][1]["label"], "Extra high");
        assert_eq!(c[1]["efforts"], json!([]));
        let o = opencode_models(
            &json!({"data":[{"providerID":"local","modelID":"active"},{"providerID":"local","modelID":"old","status":"deprecated"},{"providerID":"local","modelID":"off","enabled":false}]}),
            Some("local/active"),
        );
        assert_eq!(o.len(), 1);
        assert_eq!(o[0]["isDefault"], true);
        assert!(codex_models(&json!({"data":[{"id":"hidden","hidden":true}]})).is_empty());
    }
}
