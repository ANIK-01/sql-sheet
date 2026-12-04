//! Networking for remote servers. TLS options live with each driver (they are part of the
//! database protocol); the SSH tunnel is shared by every server driver.

pub mod ssh;

pub use ssh::{SshConfig, SshTunnel};
