use serde_json::{json, Value};
use std::collections::BTreeMap;

use crate::command::{CommandRegistry, CommandSpec};
use crate::error::{EngineError, EngineResult};
use crate::ir::{CamDocument, MachineDefinition};
use crate::trajectory::build_trajectory;

const MAX_UNDO: usize = 50;

#[derive(Clone)]
struct HistoryEntry {
    document: CamDocument,
}

pub struct CamSession {
    pub registry: CommandRegistry,
    pub machines: Vec<MachineDefinition>,
    pub enabled_plugins: BTreeMap<String, bool>,
    pub document: Option<CamDocument>,
    undo: Vec<HistoryEntry>,
    redo: Vec<HistoryEntry>,
    pub revision: u64,
    drag_snapshot: Option<HistoryEntry>,
}

impl CamSession {
    pub fn new() -> Self {
        let mut session = Self {
            registry: CommandRegistry::default(),
            machines: Vec::new(),
            enabled_plugins: BTreeMap::new(),
            document: None,
            undo: Vec::new(),
            redo: Vec::new(),
            revision: 0,
            drag_snapshot: None,
        };
        session.register_host_commands();
        session
    }

    pub fn plugin_enabled(&self, id: &str) -> bool {
        self.enabled_plugins.get(id).copied().unwrap_or(true)
    }

    pub fn require_document(&self) -> EngineResult<&CamDocument> {
        self.document.as_ref().ok_or(EngineError::NoDocument)
    }

    pub fn require_document_mut(&mut self) -> EngineResult<&mut CamDocument> {
        self.document.as_mut().ok_or(EngineError::NoDocument)
    }

    pub fn machine(&self, id: &str) -> Option<&MachineDefinition> {
        self.machines.iter().find(|m| m.id == id)
    }

    fn snapshot(&self) -> Option<HistoryEntry> {
        self.document.clone().map(|document| HistoryEntry { document })
    }

    fn push_undo(&mut self, before: Option<HistoryEntry>) {
        if let Some(entry) = before {
            self.undo.push(entry);
            if self.undo.len() > MAX_UNDO {
                self.undo.remove(0);
            }
            self.redo.clear();
        }
        self.revision += 1;
    }

    pub fn execute(&mut self, id: &str, params: &Value) -> EngineResult<Value> {
        let spec = self
            .registry
            .get(id)
            .cloned()
            .ok_or_else(|| EngineError::UnknownCommand(id.to_string()))?;
        if let Some((plugin_id, _)) = spec.id.split_once('.') {
            if self.enabled_plugins.contains_key(plugin_id) && !self.plugin_enabled(plugin_id) {
                return Err(EngineError::PluginDisabled(plugin_id.to_string()));
            }
        }
        if let Some(enabled) = spec.enabled {
            enabled(self).map_err(EngineError::msg)?;
        }
        let before = if spec.undoable && self.drag_snapshot.is_none() {
            self.snapshot()
        } else {
            None
        };
        match (spec.run)(self, params) {
            Ok(value) => {
                if spec.undoable {
                    self.push_undo(before);
                } else {
                    self.revision += 1;
                }
                Ok(value)
            }
            Err(err) => {
                if let Some(entry) = before {
                    self.document = Some(entry.document);
                }
                Err(err)
            }
        }
    }

    pub fn batch(&mut self, steps: &[Value]) -> EngineResult<Value> {
        let before = self.snapshot();
        let mut results = Vec::new();
        for (index, step) in steps.iter().enumerate() {
            let id = step
                .get("command")
                .and_then(Value::as_str)
                .ok_or_else(|| EngineError::BadParams("batch step needs command".into()))?;
            let params = step.get("params").cloned().unwrap_or(json!({}));
            match self.execute(id, &params) {
                Ok(value) => results.push(value),
                Err(err) => {
                    if let Some(entry) = before {
                        self.document = Some(entry.document);
                    }
                    return Err(EngineError::msg(format!("batch step {index} failed: {err}")));
                }
            }
        }
        Ok(json!({ "results": results }))
    }

    pub fn inspect(&self) -> Value {
        let trajectory = self
            .document
            .as_ref()
            .map(|doc| build_trajectory(&doc.program));
        json!({
            "revision": self.revision,
            "machines": self.machines,
            "enabledPlugins": self.enabled_plugins,
            "document": self.document,
            "trajectory": trajectory,
            "canUndo": !self.undo.is_empty(),
            "canRedo": !self.redo.is_empty(),
            "dirtyCount": self.undo.len(),
        })
    }

    fn register_host_commands(&mut self) {
        self.registry.register(
            CommandSpec::new("engine.commands", "List Commands", |session, _| {
                Ok(serde_json::to_value(session.registry.list(session)).unwrap_or(Value::Null))
            }),
        );
        self.registry.register(
            CommandSpec::new("engine.describe", "Describe Command", |session, params| {
                let id = params
                    .get("id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| EngineError::BadParams("id is required".into()))?;
                Ok(serde_json::to_value(session.registry.describe(id)?).unwrap_or(Value::Null))
            })
            .params("id: command id"),
        );
        self.registry.register(CommandSpec::new(
            "engine.batch",
            "Run Batch",
            |session, params| {
                let steps = params
                    .get("commands")
                    .and_then(Value::as_array)
                    .ok_or_else(|| EngineError::BadParams("commands array is required".into()))?;
                session.batch(steps)
            },
        ));
        self.registry.register(CommandSpec::new(
            "document.inspect",
            "Inspect Document",
            |session, _| Ok(session.inspect()),
        ));
        self.registry.register(CommandSpec::new("machine.list", "List Machines", |session, _| {
            Ok(json!({ "machines": session.machines }))
        }));
        self.registry.register(
            CommandSpec::new("file.new", "New Project", |session, params| {
                let machine_id = params
                    .get("machineId")
                    .and_then(Value::as_str)
                    .ok_or(EngineError::MachineRequired)?;
                if session.machine(machine_id).is_none() {
                    return Err(EngineError::UnknownMachine(machine_id.to_string()));
                }
                session.document = Some(CamDocument::new(machine_id));
                session.undo.clear();
                session.redo.clear();
                session.drag_snapshot = None;
                Ok(json!({ "machineId": machine_id }))
            })
            .params("machineId: registered machine id"),
        );
        self.registry.register(CommandSpec::new("file.close", "Close Project", |session, _| {
            session.document = None;
            session.undo.clear();
            session.redo.clear();
            session.drag_snapshot = None;
            Ok(json!({ "ok": true }))
        }));
        self.registry.register(CommandSpec::new(
            "edit.drag.begin",
            "Begin Drag",
            |session, _| {
                session.drag_snapshot = session.snapshot();
                Ok(json!({ "ok": true }))
            },
        ));
        self.registry.register(CommandSpec::new(
            "edit.drag.end",
            "End Drag",
            |session, _| {
                if let Some(before) = session.drag_snapshot.take() {
                    session.push_undo(Some(before));
                }
                Ok(json!({ "ok": true }))
            },
        ));
        self.registry.register(
            CommandSpec::new("edit.undo", "Undo", |session, _| {
                let Some(prev) = session.undo.pop() else {
                    return Err(EngineError::msg("nothing to undo"));
                };
                if let Some(current) = session.snapshot() {
                    session.redo.push(current);
                }
                session.document = Some(prev.document);
                Ok(json!({ "ok": true }))
            })
            .enabled(|session| {
                if session.undo.is_empty() {
                    Err("nothing to undo".into())
                } else {
                    Ok(())
                }
            }),
        );
        self.registry.register(
            CommandSpec::new("edit.redo", "Redo", |session, _| {
                let Some(next) = session.redo.pop() else {
                    return Err(EngineError::msg("nothing to redo"));
                };
                if let Some(current) = session.snapshot() {
                    session.undo.push(current);
                }
                session.document = Some(next.document);
                Ok(json!({ "ok": true }))
            })
            .enabled(|session| {
                if session.redo.is_empty() {
                    Err("nothing to redo".into())
                } else {
                    Ok(())
                }
            }),
        );
        self.registry.register(
            CommandSpec::new("plugin.list", "List Plugins", |session, _| {
                Ok(json!({ "enabled": session.enabled_plugins }))
            }),
        );
        self.registry.register(
            CommandSpec::new("plugin.set_enabled", "Enable Plugin", |session, params| {
                let id = params
                    .get("id")
                    .and_then(Value::as_str)
                    .ok_or_else(|| EngineError::BadParams("id is required".into()))?;
                let enabled = params.get("enabled").and_then(Value::as_bool).unwrap_or(true);
                session.enabled_plugins.insert(id.to_string(), enabled);
                Ok(json!({ "id": id, "enabled": enabled }))
            })
            .params("id: plugin id; enabled?: bool"),
        );
        self.registry.register(
            CommandSpec::new("document.replace", "Replace Document", |session, params| {
                let document: CamDocument = serde_json::from_value(params.clone())
                    .map_err(|err| EngineError::BadParams(err.to_string()))?;
                session.document = Some(document);
                Ok(json!({ "ok": true }))
            })
            .undoable(),
        );
        self.registry.register(
            CommandSpec::new("document.viewport.set", "Set Viewport", |session, params| {
                let doc = session.require_document_mut()?;
                if let Ok(viewport) = serde_json::from_value(params.clone()) {
                    doc.viewport = viewport;
                }
                Ok(json!({ "ok": true }))
            }),
        );
        self.registry.register(
            CommandSpec::new("document.workpiece.set", "Set Workpiece", |session, params| {
                let doc = session.require_document_mut()?;
                if params.is_null() {
                    doc.workpiece = None;
                } else {
                    doc.workpiece = serde_json::from_value(params.clone()).ok();
                }
                Ok(json!({ "ok": true }))
            }),
        );
        self.registry.register(
            CommandSpec::new("program.pose.set", "Set Pose", |session, params| {
                let point_id = params
                    .get("pointId")
                    .and_then(Value::as_u64)
                    .ok_or_else(|| EngineError::BadParams("pointId is required".into()))?
                    as u32;
                let doc = session.require_document_mut()?;
                let point = doc
                    .program
                    .points
                    .get_mut(&point_id)
                    .ok_or_else(|| EngineError::msg(format!("unknown point {point_id}")))?;
                if let Some(x) = params.get("x").and_then(Value::as_f64) {
                    point.xyz.x = x;
                }
                if let Some(y) = params.get("y").and_then(Value::as_f64) {
                    point.xyz.y = y;
                }
                if let Some(z) = params.get("z").and_then(Value::as_f64) {
                    point.xyz.z = z;
                }
                if let Some(native) = params.get("native") {
                    point.native = native.clone();
                }
                Ok(json!({ "pointId": point_id }))
            })
            .undoable(),
        );
    }
}

impl Default for CamSession {
    fn default() -> Self {
        Self::new()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ir::MachineDefinition;
    use serde_json::json;

    fn session_with_machine() -> CamSession {
        let mut session = CamSession::new();
        session.machines.push(MachineDefinition {
            id: "demo.arm".into(),
            vendor: "Demo".into(),
            name: "Demo Arm".into(),
            controller_plugin_id: "demo".into(),
            process_ids: vec!["process".into()],
            program_formats: vec!["prg".into()],
            axes: 6,
        });
        session
    }

    #[test]
    fn file_new_requires_machine() {
        let mut session = session_with_machine();
        let err = session.execute("file.new", &json!({})).unwrap_err();
        assert!(matches!(err, EngineError::MachineRequired));
    }

    #[test]
    fn file_new_binds_machine() {
        let mut session = session_with_machine();
        session
            .execute("file.new", &json!({ "machineId": "demo.arm" }))
            .unwrap();
        assert_eq!(
            session.document.as_ref().unwrap().machine_id,
            "demo.arm"
        );
    }

    #[test]
    fn file_close_clears_document() {
        let mut session = session_with_machine();
        session
            .execute("file.new", &json!({ "machineId": "demo.arm" }))
            .unwrap();
        session.execute("file.close", &json!({})).unwrap();
        assert!(session.document.is_none());
        assert!(!session.inspect()["canUndo"].as_bool().unwrap());
    }

    #[test]
    fn disabled_plugin_command_is_rejected() {
        let mut session = session_with_machine();
        session.enabled_plugins.insert("demo".into(), false);
        session.registry.register(CommandSpec::new("demo.ping", "Ping", |_, _| {
            Ok(json!({ "ok": true }))
        }));
        let err = session.execute("demo.ping", &json!({})).unwrap_err();
        assert!(matches!(err, EngineError::PluginDisabled(_)));
    }
}
