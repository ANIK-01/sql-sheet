//! Runs only when SQLSHEET_TEST_MYSQL is set, e.g. "127.0.0.1:3306:root:" (host:port:user:password).

use sql_sheet_lib::core::{query, value, PageRequest, QueryOutcome, TableRef};
use sql_sheet_lib::drivers::{self, ConnectConfig};

fn config() -> Option<ConnectConfig> {
    let s = std::env::var("SQLSHEET_TEST_MYSQL").ok()?;
    let p: Vec<&str> = s.splitn(4, ':').collect();
    Some(ConnectConfig {
        driver: "mysql".into(),
        host: p[0].into(),
        port: p[1].parse().ok()?,
        user: p[2].into(),
        password: p.get(3).unwrap_or(&"").to_string(),
        ..Default::default()
    })
}

#[tokio::test]
async fn mysql_end_to_end() {
    let Some(cfg) = config() else { return };
    let d = drivers::connect(&cfg, None).await.expect("connect");
    assert!(d.version().contains("MariaDB") || d.version().contains("MySQL"));
    d.run(None, "CREATE DATABASE IF NOT EXISTS sqlsheet_test", 10).await.unwrap();
    d.run(Some("sqlsheet_test"), "DROP TABLE IF EXISTS t", 10).await.unwrap();
    d.run(Some("sqlsheet_test"), "CREATE TABLE t (id INT PRIMARY KEY, name VARCHAR(40), price DECIMAL(10,2), at DATETIME, big BIGINT UNSIGNED, data BLOB, flag BIT(1))", 10).await.unwrap();
    match d.run(Some("sqlsheet_test"), "INSERT INTO t VALUES (1,'Zoë 100%_off',12.50,'2026-12-04 10:30:00',18446744073709551615,0x00FF,b'1'),(2,'O''Brien',NULL,NULL,5,'text',b'0')", 10).await.unwrap() {
        QueryOutcome::Changed { affected, .. } => assert_eq!(affected, 2),
        _ => panic!(),
    }
    assert!(d.databases().await.unwrap().contains(&"sqlsheet_test".to_string()));
    let tables = d.tables("sqlsheet_test").await.unwrap();
    assert_eq!(tables[0].label, "t");
    let t = TableRef { db: Some("sqlsheet_test".into()), schema: None, name: "t".into() };
    let cols = d.columns(&t).await.unwrap();
    assert_eq!(cols[2].type_name, "decimal(10,2)");

    let req = PageRequest { limit: 10, filter: "100%_".into(), ..Default::default() };
    let s = query::select_page(d.dialect(), &t, &cols, &req);
    let r = d.fetch(None, &s.sql, &s.params).await.unwrap();
    assert_eq!(r.rows.len(), 1, "filter with % and _ matched literally");
    let row = &r.rows[0];
    assert_eq!(row[1], value::text("Zoë 100%_off"));
    assert_eq!(row[2], value::text("12.50"), "decimals exactly as stored");
    assert_eq!(row[3], value::text("2026-12-04 10:30:00"));
    assert_eq!(row[4], value::text("18446744073709551615"));
    assert_eq!(row[5], value::text("0x00FF"));
    assert_eq!(row[6], value::int(1));
    let c = query::count(d.dialect(), &t, &cols, &PageRequest { filter: "brien".into(), ..Default::default() });
    assert_eq!(d.fetch(None, &c.sql, &c.params).await.unwrap().rows[0][0], value::int(1));

    match d.run(Some("sqlsheet_test"), "SELECT * FROM t WHERE id < 0", 10).await.unwrap() {
        QueryOutcome::Rows { columns, rows, .. } => {
            assert_eq!(columns.len(), 7, "empty result still has columns");
            assert!(rows.is_empty());
        }
        _ => panic!(),
    }
    // big result is capped, connection still usable afterwards
    match d.run(None, "SELECT seq FROM seq_1_to_50000", 1000).await {
        Ok(QueryOutcome::Rows { rows, truncated, .. }) => assert!(rows.len() == 1000 && truncated),
        Ok(_) => panic!(),
        Err(_) => {} // MySQL has no seq tables; MariaDB only
    }
    let (tx, mut rx) = tokio::sync::mpsc::channel(2);
    let s = query::select_all(d.dialect(), &t, &cols, &PageRequest::default());
    let header = d.stream(None, &s.sql, &s.params, tx).await.unwrap();
    assert_eq!(header.len(), 7);
    let mut n = 0;
    while let Some(b) = rx.recv().await { n += b.len(); }
    assert_eq!(n, 2);
    for _ in 0..6 {
        assert!(matches!(d.run(None, "SELECT 1", 10).await.unwrap(), QueryOutcome::Rows { .. }));
    }
    d.run(None, "DROP DATABASE sqlsheet_test", 10).await.unwrap();
    d.close().await;
}

#[tokio::test]
async fn friendly_error_when_server_is_down() {
    if config().is_none() { return; }
    let cfg = ConnectConfig { driver: "mysql".into(), host: "127.0.0.1".into(), port: 3399, user: "root".into(), ..Default::default() };
    let e = drivers::connect(&cfg, None).await.err().expect("should fail").to_string();
    assert!(e.contains("Can't reach MySQL at 127.0.0.1:3399"), "{e}");
}
