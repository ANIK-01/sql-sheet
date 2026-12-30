//! Column filters, copied SQL and Add row against real databases. SQLite always runs;
//! MySQL and Postgres run when SQLSHEET_TEST_MYSQL / SQLSHEET_TEST_PG are set.

use sql_sheet_lib::core::query::{self, Render};
use sql_sheet_lib::core::{value, ColumnFilter, Driver, FilterOp, PageRequest, QueryOutcome, TableRef};
use sql_sheet_lib::drivers::{self, sqlite::SqliteDriver, ConnectConfig};

fn server(var: &str, driver: &str) -> Option<ConnectConfig> {
    let s = std::env::var(var).ok()?;
    let p: Vec<&str> = s.splitn(4, ':').collect();
    Some(ConnectConfig {
        driver: driver.into(),
        host: p[0].into(),
        port: p[1].parse().ok()?,
        user: p[2].into(),
        password: p.get(3).unwrap_or(&"").to_string(),
        ..Default::default()
    })
}

fn f(column: &str, op: FilterOp, value: &str, value2: &str) -> ColumnFilter {
    ColumnFilter { column: column.into(), op, value: value.into(), value2: value2.into() }
}

fn some(v: &str) -> Option<String> {
    Some(v.to_string())
}

async fn count(d: &dyn Driver, t: &TableRef, filters: Vec<ColumnFilter>) -> u64 {
    let cols = d.columns(t).await.unwrap();
    let req = PageRequest { column_filters: filters.clone(), ..Default::default() };
    let s = query::count(d.dialect(), t, &cols, &req);
    let r = d.fetch(t.db.as_deref(), &s.sql, &s.params).await.unwrap();
    let n = r.rows[0][0].as_u64().or_else(|| r.rows[0][0].as_str().and_then(|x| x.parse().ok())).unwrap();
    // the SQL Copy SQL gives must run and agree
    let readable = query::readable_select(d.dialect(), &d.dialect().table(t), &cols, &req);
    match d.run(t.db.as_deref(), readable.trim_end_matches(';'), 1000).await.unwrap() {
        QueryOutcome::Rows { rows, .. } => assert_eq!(rows.len() as u64, n, "copied SQL disagrees: {readable}"),
        other => panic!("{other:?}"),
    }
    n
}

/// Same checks for every database: `ddl` creates `orders`.
async fn check(d: &dyn Driver, t: TableRef, ddl: &str) {
    let db = t.db.as_deref();
    d.run(db, ddl, 10).await.unwrap();
    let cols = d.columns(&t).await.unwrap();
    let col = |n: &str| cols.iter().find(|c| c.name == n).unwrap().clone();
    assert!(col("id").auto, "{cols:?}");
    assert!(!col("status").nullable && col("total").nullable, "{cols:?}");
    assert!(col("note").default.is_some(), "{cols:?}");

    let rows: Vec<Vec<(String, Option<String>)>> = vec![
        vec![("status".into(), some("it's \\ ok")), ("total".into(), some("12.50")), ("at".into(), some("2026-03-01 10:00:00"))],
        vec![("status".into(), some("cancelled")), ("total".into(), some("9000")), ("at".into(), None)],
        vec![("status".into(), some("cancelled")), ("total".into(), None)],
    ];
    for r in &rows {
        let sql = query::insert(d.dialect(), &t, &cols, r, Render::Run);
        d.run(db, sql.trim_end_matches(';'), 0).await.unwrap_or_else(|e| panic!("{sql}: {e}"));
    }
    // quotes and backslashes are stored exactly; defaults and auto ids are filled in
    let s = query::select_all(d.dialect(), &t, &cols, &PageRequest { sort: Some("id".into()), ..Default::default() });
    let got = d.fetch(db, &s.sql, &s.params).await.unwrap();
    let ci = |n: &str| got.columns.iter().position(|c| c == n).unwrap();
    assert_eq!(got.rows.len(), 3);
    assert_eq!(value::to_text(&got.rows[0][ci("status")]), "it's \\ ok");
    assert_eq!(value::to_text(&got.rows[0][ci("note")]), "x");
    assert!(!got.rows[2][ci("id")].is_null());

    use FilterOp::*;
    assert_eq!(count(d, &t, vec![f("status", Equals, "cancelled", "")]).await, 2);
    assert_eq!(count(d, &t, vec![f("status", NotEquals, "cancelled", "")]).await, 1);
    assert_eq!(count(d, &t, vec![f("total", Gt, "5000", "")]).await, 1);
    assert_eq!(count(d, &t, vec![f("total", Between, "10", "20")]).await, 1);
    assert_eq!(count(d, &t, vec![f("total", IsNull, "", "")]).await, 1);
    assert_eq!(count(d, &t, vec![f("at", Gte, "2026-01-01", "")]).await, 1);
    assert_eq!(count(d, &t, vec![f("status", Contains, "\\", "")]).await, 1);
    assert_eq!(count(d, &t, vec![f("status", Contains, "'s", "")]).await, 1);
    // text matching ignores case on all three
    assert_eq!(count(d, &t, vec![f("status", StartsWith, "CANC", "")]).await, 2);
    assert_eq!(count(d, &t, vec![f("status", Equals, "cancelled", ""), f("total", NotNull, "", "")]).await, 1);
    assert_eq!(count(d, &t, vec![f("note", Empty, "", "")]).await, 0);
    // IN and NOT IN: one value per line; NOT IN keeps NULLs, like Not equal
    assert_eq!(count(d, &t, vec![f("status", In, "cancelled\nit's \\ ok\nnope", "")]).await, 3);
    assert_eq!(count(d, &t, vec![f("status", NotIn, "cancelled", "")]).await, 1);
    assert_eq!(count(d, &t, vec![f("total", NotIn, "9000", "")]).await, 2);
    assert_eq!(count(d, &t, vec![f("total", In, "9000\n99999", "")]).await, 1);

    // a row of nothing but defaults
    let sql = query::insert(d.dialect(), &t, &cols, &[("status".to_string(), some("x"))], Render::Run);
    d.run(db, sql.trim_end_matches(';'), 0).await.unwrap();
}

#[tokio::test]
async fn sqlite_filters_and_insert() {
    let dir = std::env::temp_dir().join(format!("sqlsheet-edit-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("edit.sqlite3");
    let _ = std::fs::remove_file(&file);
    rusqlite::Connection::open(&file).unwrap().execute_batch("CREATE TABLE other (x)").unwrap();
    let d = SqliteDriver::open(file.to_str().unwrap(), false, false).await.unwrap();
    let t = TableRef { db: None, schema: None, name: "orders".into() };
    check(&d, t, "CREATE TABLE orders (id INTEGER PRIMARY KEY, status TEXT NOT NULL, total NUMERIC, at TEXT, note TEXT DEFAULT 'x')").await;
    d.close().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn mysql_filters_and_insert() {
    let Some(cfg) = server("SQLSHEET_TEST_MYSQL", "mysql") else { return };
    let d = drivers::connect(&cfg, None).await.expect("connect");
    d.run(None, "DROP DATABASE IF EXISTS sqlsheet_edit", 10).await.unwrap();
    d.run(None, "CREATE DATABASE sqlsheet_edit", 10).await.unwrap();
    let t = TableRef { db: Some("sqlsheet_edit".into()), schema: None, name: "orders".into() };
    check(d.as_ref(), t, "CREATE TABLE orders (id int AUTO_INCREMENT PRIMARY KEY, status varchar(20) NOT NULL, total decimal(10,2) NULL, at datetime NULL, note varchar(20) DEFAULT 'x')").await;
    d.run(None, "DROP DATABASE sqlsheet_edit", 10).await.unwrap();
}

#[tokio::test]
async fn postgres_filters_and_insert() {
    let Some(cfg) = server("SQLSHEET_TEST_PG", "postgres") else { return };
    let d = drivers::connect(&cfg, None).await.expect("connect");
    let _ = d.run(None, "DROP DATABASE IF EXISTS sqlsheet_edit", 10).await;
    d.run(None, "CREATE DATABASE sqlsheet_edit", 10).await.unwrap();
    let t = TableRef { db: Some("sqlsheet_edit".into()), schema: Some("public".into()), name: "orders".into() };
    check(d.as_ref(), t.clone(), "CREATE TABLE orders (id serial PRIMARY KEY, status varchar(20) NOT NULL, total numeric(10,2), at timestamp, note text DEFAULT 'x', ok boolean, n int GENERATED ALWAYS AS IDENTITY)").await;
    // typed columns take text from the form: boolean, timestamp and identity
    let cols = d.columns(&t).await.unwrap();
    assert!(cols.iter().find(|c| c.name == "n").unwrap().auto);
    let sql = query::insert(d.dialect(), &t, &cols, &[("status".into(), some("b")), ("ok".into(), some("true")), ("at".into(), some("2026-12-04"))], Render::Run);
    d.run(t.db.as_deref(), sql.trim_end_matches(';'), 0).await.unwrap_or_else(|e| panic!("{sql}: {e}"));
    drop(d);
    let admin = drivers::connect(&cfg, None).await.unwrap();
    let _ = admin.run(None, "DROP DATABASE sqlsheet_edit WITH (FORCE)", 10).await;
}
