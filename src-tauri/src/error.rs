//! One error type for the whole back end. It reaches the UI as a plain, readable message.

use serde::{Serialize, Serializer};

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    /// A message meant for the user, already worded for them.
    #[error("{0}")]
    Message(String),
    #[error("Canceled.")]
    Canceled,
    #[error("{0}")]
    Io(#[from] std::io::Error),
}

impl AppError {
    pub fn msg(text: impl Into<String>) -> Self {
        AppError::Message(text.into())
    }
}

/// Tauri sends command errors to the UI as JSON; a plain string is all the UI needs.
impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&self.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;
