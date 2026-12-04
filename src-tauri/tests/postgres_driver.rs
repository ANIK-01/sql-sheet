//! Runs only when SQLSHEET_TEST_PG is set, e.g. "127.0.0.1:5432:postgres:secret".

use sql_sheet_lib::core::{query, value, PageRequest, QueryOutcome, TableRef};
use sql_sheet_lib::drivers::{self, ConnectConfig};

fn config() -> Option<ConnectConfig> {
    let s = std::env::var("SQLSHEET_TEST_PG").ok()?;
    let p: Vec<&str> = s.splitn(4, ':').collect();
    Some(ConnectConfig {
        driver: "postgres".into(),
        host: p[0].into(),
        port: p[1].parse().ok()?,
        user: p[2].into(),
        password: p.get(3).unwrap_or(&"").to_string(),
        ..Default::default()
    })
}

#[tokio::test]
async fn postgres_end_to_end() {
    let Some(cfg) = config() else { return };
    let d = drivers::connect(&cfg, None).await.expect("connect");
    assert!(d.version().starts_with("PostgreSQL"));
    let _ = d.run(None, "DROP DATABASE IF EXISTS sqlsheet_test", 10).await;
    d.run(None, "CREATE DATABASE sqlsheet_test", 10).await.unwrap();
    let db = Some("sqlsheet_test");
    d.run(db, "CREATE SCHEMA sales; CREATE TABLE public.t (id int primary key, name text, price numeric(10,2), at timestamptz, ok boolean, data bytea, tags text[], meta jsonb); CREATE TABLE sales.deals (id int)", 10).await.unwrap();
    d.run(db, "INSERT INTO public.t VALUES (1,'Zoë 100%_off',12.50,'2026-12-04 10:30:00+00',true,'\\x00ff','{a,b}','{\"k\":1}'),(2,'O''Brien',NULL,NULL,false,NULL,NULL,NULL)", 10).await.unwrap();
    let dbs = d.databases().await.unwrap();
    assert!(dbs.contains(&"sqlsheet_test".to_string()), "{dbs:?}");
    let tables = d.tables("sqlsheet_test").await.unwrap();
    let labels: Vec<_> = tables.iter().map(|t| t.label.clone()).collect();
    assert_eq!(labels, vec!["t", "sales.deals"]);

    let t = TableRef { db: Some("sqlsheet_test".into()), schema: Some("public".into()), name: "t".into() };
    let cols = d.columns(&t).await.unwrap();
    assert_eq!(cols[2].type_name, "numeric(10,2)");
    let req = PageRequest { limit: 10, filter: "100%_".into(), sort: Some("price".into()), ..Default::default() };
    let s = query::select_page(d.dialect(), &t, &cols, &req);
    let r = d.fetch(t.db.as_deref(), &s.sql, &s.params).await.unwrap();
    assert_eq!(r.rows.len(), 1);
    let row = &r.rows[0];
    assert_eq!(row[1], value::text("Zoë 100%_off"));
    assert_eq!(row[2], value::text("12.50"), "decimals exactly as stored");
    assert!(row[3].as_str().unwrap().starts_with("2026-12-04"));
    assert_eq!(row[4], value::boolean(true));
    assert_eq!(row[5], value::text("0x00FF"));
    assert_eq!(row[6], value::text("{a,b}"));
    assert_eq!(row[7], value::text("{\"k\": 1}"));
    // NULLs first when sorting ascending, like the other databases
    let all = query::select_page(d.dialect(), &t, &cols, &PageRequest { limit: 10, sort: Some("price".into()), ..Default::default() });
    assert_eq!(d.fetch(t.db.as_deref(), &all.sql, &[]).await.unwrap().rows[0][0], value::int(2));
    let c = query::count(d.dialect(), &t, &cols, &PageRequest { filter: "BRIEN".into(), ..Default::default() });
    assert_eq!(d.fetch(t.db.as_deref(), &c.sql, &c.params).await.unwrap().rows[0][0], value::int(1));

    match d.run(db, "SELECT * FROM t WHERE id < 0", 10).await.unwrap() {
        QueryOutcome::Rows { columns, rows, .. } => assert!(columns.len() == 8 && rows.is_empty()),
        _ => panic!(),
    }
    match d.run(db, "SELECT g FROM generate_series(1, 50000) g", 1000).await.unwrap() {
        QueryOutcome::Rows { rows, truncated, .. } => assert!(rows.len() == 1000 && truncated),
        _ => panic!(),
    }
    match d.run(db, "UPDATE t SET name = name", 10).await.unwrap() {
        QueryOutcome::Changed { affected, .. } => assert_eq!(affected, 2),
        _ => panic!(),
    }
    let (tx, mut rx) = tokio::sync::mpsc::channel(2);
    let s = query::select_all(d.dialect(), &t, &cols, &PageRequest::default());
    assert_eq!(d.stream(t.db.as_deref(), &s.sql, &s.params, tx).await.unwrap().len(), 8);
    let mut n = 0;
    while let Some(b) = rx.recv().await { n += b.len(); }
    assert_eq!(n, 2);
    d.close().await;
    let d2 = drivers::connect(&cfg, None).await.unwrap();
    d2.run(None, "DROP DATABASE sqlsheet_test", 10).await.unwrap();
    d2.close().await;
}

#[tokio::test]
async fn wrong_password_message() {
    let Some(mut cfg) = config() else { return };
    cfg.password = "definitely-wrong".into();
    let e = drivers::connect(&cfg, None).await.err().unwrap().to_string();
    assert!(e.starts_with("Wrong user name or password"), "{e}");
}
