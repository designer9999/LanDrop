//! The Tauri command surface: thin wrappers that take the frontend's
//! arguments, call one function, and return its result. The names and
//! argument names are the frontend's contract.

mod files;
mod history;
mod ipc_body;
mod lan;
mod media;
mod notifications;
mod system;

pub(crate) use files::*;
pub(crate) use history::*;
pub(crate) use lan::*;
pub(crate) use media::*;
pub(crate) use notifications::*;
pub(crate) use system::*;
