use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

use crate::error::{EngineError, EngineResult};
use crate::session::CamSession;

pub type CommandFn = fn(&mut CamSession, &Value) -> EngineResult<Value>;
pub type EnabledFn = fn(&CamSession) -> Result<(), String>;

#[derive(Clone)]
pub struct CommandSpec {
    pub id: String,
    pub label: String,
    pub params: String,
    pub undoable: bool,
    pub run: CommandFn,
    pub enabled: Option<EnabledFn>,
}

impl CommandSpec {
    pub fn new(id: impl Into<String>, label: impl Into<String>, run: CommandFn) -> Self {
        Self {
            id: id.into(),
            label: label.into(),
            params: String::new(),
            undoable: false,
            run,
            enabled: None,
        }
    }

    pub fn params(mut self, params: impl Into<String>) -> Self {
        self.params = params.into();
        self
    }

    pub fn undoable(mut self) -> Self {
        self.undoable = true;
        self
    }

    pub fn enabled(mut self, enabled: EnabledFn) -> Self {
        self.enabled = Some(enabled);
        self
    }
}

#[derive(Default)]
pub struct CommandRegistry {
    commands: BTreeMap<String, CommandSpec>,
}

impl CommandRegistry {
    pub fn register(&mut self, spec: CommandSpec) {
        self.commands.insert(spec.id.to_ascii_lowercase(), spec);
    }

    pub fn get(&self, id: &str) -> Option<&CommandSpec> {
        self.commands.get(&id.to_ascii_lowercase())
    }

    pub fn list(&self, session: &CamSession) -> Vec<CommandInfo> {
        self.commands
            .values()
            .map(|spec| {
                let (enabled, disabled_reason) = match spec.enabled {
                    Some(check) => match check(session) {
                        Ok(()) => (true, None),
                        Err(reason) => (false, Some(reason)),
                    },
                    None => (true, None),
                };
                CommandInfo {
                    id: spec.id.clone(),
                    label: spec.label.clone(),
                    params: spec.params.clone(),
                    enabled,
                    disabled_reason,
                }
            })
            .collect()
    }

    pub fn describe(&self, id: &str) -> EngineResult<CommandInfo> {
        let spec = self
            .get(id)
            .ok_or_else(|| EngineError::UnknownCommand(suggest(id, self.commands.keys())))?;
        Ok(CommandInfo {
            id: spec.id.clone(),
            label: spec.label.clone(),
            params: spec.params.clone(),
            enabled: true,
            disabled_reason: None,
        })
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandInfo {
    pub id: String,
    pub label: String,
    pub params: String,
    pub enabled: bool,
    pub disabled_reason: Option<String>,
}

fn suggest<'a>(id: &str, keys: impl Iterator<Item = &'a String>) -> String {
    let lower = id.to_ascii_lowercase();
    let mut close: Vec<&String> = keys
        .filter(|key| key.contains(&lower) || lower.contains(key.as_str()) || key.ends_with(lower.rsplit('.').next().unwrap_or("")))
        .take(3)
        .collect();
    if close.is_empty() {
        return id.to_string();
    }
    close.truncate(3);
    format!(
        "{id} (did you mean {}?)",
        close.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")
    )
}
