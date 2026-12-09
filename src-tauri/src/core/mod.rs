//! Shared building blocks used by every database driver and service.
//!
//! - `model`:    data shapes that travel between back end and UI
//! - `value`:    turning driver values into grid cells
//! - `dialect`:  the small SQL differences between databases
//! - `driver`:   the contract every database implements
//! - `query`:    paging, sorting, filtering and counting SQL, written once
//! - `memtable`: in-memory rows (query results) with the same paging/sort/filter

pub mod alter;
pub mod change;
pub mod dialect;
pub mod driver;
pub mod memtable;
pub mod model;
pub mod query;
pub mod value;

pub use dialect::Dialect;
pub use driver::{Driver, RowSender, Script};
pub use model::*;
