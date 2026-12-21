use cellcam_engine::session::CamSession;
use cellcam_engine::{EngineError, EngineResult, MachineDefinition};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    pub description: String,
    #[serde(default)]
    pub entries: Vec<PluginEntry>,
    #[serde(default)]
    pub ui_slots: Vec<UiSlot>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PluginEntry {
    pub name: String,
    pub kind: String,
    #[serde(default)]
    pub extensions: Vec<String>,
    #[serde(default)]
    pub effect: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct UiSlot {
    pub kind: String,
    pub name: String,
}

pub trait Plugin: Send + Sync {
    fn manifest(&self) -> &PluginManifest;
    fn machines(&self) -> Vec<MachineDefinition> {
        Vec::new()
    }
    fn register(&self, session: &mut CamSession);
    fn import_bytes(
        &self,
        _session: &mut CamSession,
        _filename: &str,
        _ext: &str,
        _bytes: &[u8],
    ) -> EngineResult<Value> {
        Err(EngineError::msg("plugin cannot import this format"))
    }
    fn export_bytes(&self, _session: &CamSession, _ext: &str) -> EngineResult<Vec<u8>> {
        Err(EngineError::msg("plugin cannot export this format"))
    }
    fn inspect_contribution(&self, _session: &CamSession) -> Value {
        Value::Null
    }
    fn after_open(&self, _session: &mut CamSession) -> EngineResult<()> {
        Ok(())
    }
    fn load_legacy_project(
        &self,
        _session: &mut CamSession,
        _filename: &str,
        _project: &Value,
    ) -> EngineResult<()> {
        Ok(())
    }
    fn apply_legacy_save(&self, _session: &mut CamSession, _body: &Value) -> EngineResult<()> {
        Ok(())
    }
}

pub struct PluginHost {
    plugins: Vec<Box<dyn Plugin>>,
}

impl PluginHost {
    pub fn new() -> Self {
        Self { plugins: Vec::new() }
    }

    pub fn register_plugin(&mut self, plugin: Box<dyn Plugin>, session: &mut CamSession) {
        let id = plugin.manifest().id.clone();
        session.enabled_plugins.entry(id).or_insert(true);
        session.machines.extend(plugin.machines());
        plugin.register(session);
        self.plugins.push(plugin);
    }

    pub fn manifests(&self) -> Vec<PluginManifest> {
        self.plugins.iter().map(|p| p.manifest().clone()).collect()
    }

    pub fn importer_for<'a>(&'a self, session: &CamSession, ext: &str) -> Option<&'a dyn Plugin> {
        let ext = ext.trim_start_matches('.').to_ascii_lowercase();
        self.plugins.iter().map(|p| p.as_ref()).find(|plugin| {
            session.plugin_enabled(&plugin.manifest().id)
                && plugin.manifest().entries.iter().any(|entry| {
                    entry.kind == "importer" && entry.extensions.iter().any(|e| e == &ext)
                })
        })
    }

    pub fn exporter_for<'a>(&'a self, session: &CamSession, ext: &str) -> Option<&'a dyn Plugin> {
        let ext = ext.trim_start_matches('.').to_ascii_lowercase();
        self.plugins.iter().map(|p| p.as_ref()).find(|plugin| {
            session.plugin_enabled(&plugin.manifest().id)
                && plugin.manifest().entries.iter().any(|entry| {
                    entry.kind == "exporter" && entry.extensions.iter().any(|e| e == &ext)
                })
        })
    }

    pub fn inspect(&self, session: &CamSession) -> Value {
        let mut plugins = BTreeMap::new();
        for plugin in &self.plugins {
            if session.plugin_enabled(&plugin.manifest().id) {
                plugins.insert(plugin.manifest().id.clone(), plugin.inspect_contribution(session));
            }
        }
        serde_json::json!({
            "manifests": self.manifests(),
            "contributions": plugins,
        })
    }

    pub fn after_open(&self, session: &mut CamSession) -> EngineResult<()> {
        for plugin in &self.plugins {
            if session.plugin_enabled(&plugin.manifest().id) {
                plugin.after_open(session)?;
            }
        }
        Ok(())
    }

    pub fn load_legacy_project(
        &self,
        session: &mut CamSession,
        filename: &str,
        project: &Value,
    ) -> EngineResult<()> {
        for plugin in &self.plugins {
            if session.plugin_enabled(&plugin.manifest().id) {
                plugin.load_legacy_project(session, filename, project)?;
            }
        }
        Ok(())
    }

    pub fn apply_legacy_save(&self, session: &mut CamSession, body: &Value) -> EngineResult<()> {
        for plugin in &self.plugins {
            if session.plugin_enabled(&plugin.manifest().id) {
                plugin.apply_legacy_save(session, body)?;
            }
        }
        Ok(())
    }

    pub fn dialog_filters(&self, session: &CamSession, kind: &str) -> Vec<(String, Vec<String>)> {
        let mut filters = Vec::new();
        for plugin in &self.plugins {
            if !session.plugin_enabled(&plugin.manifest().id) {
                continue;
            }
            let mut extensions = Vec::new();
            for entry in &plugin.manifest().entries {
                if entry.kind != kind {
                    continue;
                }
                for ext in &entry.extensions {
                    if !extensions.contains(ext) {
                        extensions.push(ext.clone());
                    }
                }
            }
            if !extensions.is_empty() {
                filters.push((plugin.manifest().name.clone(), extensions));
            }
        }
        filters
    }
}

impl Default for PluginHost {
    fn default() -> Self {
        Self::new()
    }
}
