//! Runs only when SQLSHEET_TEST_SSH is set: "host:port:user:password:ed25519_key:passphrase:rsa_key".
//! Also needs SQLSHEET_TEST_MYSQL / SQLSHEET_TEST_PG for the database behind the tunnel.

use sql_sheet_lib::core::QueryOutcome;
use sql_sheet_lib::drivers::{self, ConnectConfig};
use sql_sheet_lib::net::{SshConfig, SshTunnel};

fn ssh() -> Option<(SshConfig, String, String, String)> {
    let s = std::env::var("SQLSHEET_TEST_SSH").ok()?;
    let p: Vec<String> = s.split(':').map(String::from).collect();
    Some((
        SshConfig { enabled: true, host: p[0].clone(), port: p[1].parse().ok()?, user: p[2].clone(), auth: "password".into(), password: p[3].clone(), ..Default::default() },
        p[4].clone(),
        p[5].clone(),
        p[6].clone(),
    ))
}

fn server(var: &str, driver: &str) -> Option<ConnectConfig> {
    let s = std::env::var(var).ok()?;
    let p: Vec<&str> = s.splitn(4, ':').collect();
    Some(ConnectConfig { driver: driver.into(), host: p[0].into(), port: p[1].parse().ok()?, user: p[2].into(), password: p.get(3).unwrap_or(&"").to_string(), ..Default::default() })
}

async fn timed<T>(label: &str, f: impl std::future::Future<Output = T>) -> T {
    let t0 = std::time::Instant::now();
    let r = f.await;
    eprintln!("{label}: {} ms", t0.elapsed().as_millis());
    r
}

async fn select_one(cfg: &ConnectConfig, t: &SshTunnel) {
    let d = drivers::connect(cfg, Some(t.endpoint())).await.expect("db through tunnel");
    match d.run(None, "SELECT 1", 10).await.unwrap() {
        QueryOutcome::Rows { rows, .. } => assert_eq!(rows.len(), 1),
        _ => panic!(),
    }
    d.close().await;
}

#[tokio::test]
async fn tunnel_password_and_keys() {
    let Some((pw, ed, pass, rsa)) = ssh() else { return };
    let my = server("SQLSHEET_TEST_MYSQL", "mysql").expect("mysql");
    let pg = server("SQLSHEET_TEST_PG", "postgres").expect("pg");

    // password login, MySQL behind it
    let t = timed("password", SshTunnel::open(&pw, &my.host, my.port, None)).await.expect("password tunnel");
    assert!(t.fingerprint.starts_with("SHA256:"));
    select_one(&my, &t).await;
    let fp = t.fingerprint.clone();
    t.close().await;

    // ed25519 key with passphrase, Postgres behind it, known fingerprint
    let key = SshConfig { auth: "key".into(), key_file: ed.clone(), passphrase: pass.clone(), password: String::new(), ..pw.clone() };
    let t = timed("ed25519", SshTunnel::open(&key, &pg.host, pg.port, Some(fp.clone()))).await.expect("ed25519 tunnel");
    select_one(&pg, &t).await;
    // several connections through one tunnel at once
    let (a, b) = tokio::join!(drivers::connect(&pg, Some(t.endpoint())), drivers::connect(&pg, Some(t.endpoint())));
    assert!(a.is_ok() && b.is_ok());
    t.close().await;

    // RSA key without passphrase
    let key = SshConfig { auth: "key".into(), key_file: rsa, passphrase: String::new(), password: String::new(), ..pw.clone() };
    let t = timed("rsa", SshTunnel::open(&key, &my.host, my.port, None)).await.expect("rsa tunnel");
    select_one(&my, &t).await;
    t.close().await;

    // wrong password
    let bad = SshConfig { password: "nope".into(), ..pw.clone() };
    let e = timed("wrong pw", SshTunnel::open(&bad, &my.host, my.port, None)).await.err().unwrap().to_string();
    assert!(e.contains("SSH login refused"), "{e}");

    // wrong passphrase
    let bad = SshConfig { auth: "key".into(), key_file: ed, passphrase: "wrong".into(), ..pw.clone() };
    let e = SshTunnel::open(&bad, &my.host, my.port, None).await.err().unwrap().to_string();
    assert!(e.contains("Can't read the SSH key file"), "{e}");

    // server key changed
    let e = SshTunnel::open(&pw, &my.host, my.port, Some("SHA256:something-else".into())).await.err().unwrap().to_string();
    assert!(e.contains("key has changed"), "{e}");

    // database not reachable from the SSH server
    let e = timed("db unreachable", SshTunnel::open(&pw, "127.0.0.1", 3399, None)).await.err().unwrap().to_string();
    assert!(e.contains("can't reach the database"), "{e}");

    // SSH server down
    let down = SshConfig { port: 2299, ..pw.clone() };
    let e = SshTunnel::open(&down, &my.host, my.port, None).await.err().unwrap().to_string();
    assert!(e.contains("Can't reach SSH server"), "{e}");
}
