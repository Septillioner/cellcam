use thiserror::Error;

pub type EngineResult<T> = Result<T, EngineError>;

#[derive(Debug, Error)]
pub enum EngineError {
    #[error("{0}")]
    Message(String),
    #[error("unknown command: {0}")]
    UnknownCommand(String),
    #[error("bad params: {0}")]
    BadParams(String),
    #[error("no document is open")]
    NoDocument,
    #[error("machine is required to start a project")]
    MachineRequired,
    #[error("unknown machine: {0}")]
    UnknownMachine(String),
    #[error("plugin disabled: {0}")]
    PluginDisabled(String),
}

impl EngineError {
    pub fn msg(text: impl Into<String>) -> Self {
        Self::Message(text.into())
    }
}
