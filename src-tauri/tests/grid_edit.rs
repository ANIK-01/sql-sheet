//! Cells edited in the grid and saved together: one UPDATE per row, all or nothing.
//! SQLite always runs; MySQL and Postgres when SQLSHEET_TEST_MYSQL / SQLSHEET_TEST_PG are set.

use serde_json::json;
use sql_sheet_lib::core::{value, QueryOutcome, TableRef};
use sql_sheet_lib::drivers::ConnectConfig;
use sql_sheet_lib::services::change::{self, CellSet, Change, RowEdit};
use sql_sheet_lib::services::{connect, App};
use sql_sheet_lib::store::Store;

fn app(tag: &str) -> App {
    let dir = std::env::temp_dir().join(format!("sqlsheet-grid-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    std::fs::create_dir_all(&dir).unwrap();
    App { sessions: Default::default(), store: Store::open(&dir.join("data")), temp_root: dir.join("temp") }
}

fn server(var: &str, driver: &str) -> Option<ConnectConfig> {
    let s = std::env::var(var).ok()?;
    let p: Vec<&str> = s.splitn(4, ':').collect();
    Some(ConnectConfig { name: driver.into(), driver: driver.into(), host: p[0].into(), port: p[1].parse().ok()?, user: p[2].into(), password: p.get(3).unwrap_or(&"").to_string(), ..Default::default() })
}

async fn rows(app: &App, id: &str, db: Option<&str>, sql: &str) -> Vec<Vec<String>> {
    match app.sessions.get(id).unwrap().driver.run(db, sql, 1000).await.unwrap() {
        QueryOutcome::Rows { rows, .. } => rows.iter().map(|r| r.iter().map(value::to_text).collect()).collect(),
        other => panic!("{other:?}"),
    }
}

async fn exec(app: &App, id: &str, db: Option<&str>, sql: &str) {
    app.sessions.get(id).unwrap().driver.run(db, sql, 0).await.unwrap_or_else(|e| panic!("{sql}: {e}"));
}

fn edit(row: serde_json::Value, set: &[(&str, Option<&str>)]) -> RowEdit {
    RowEdit {
        row: row.as_array().unwrap().clone(),
        set: set.iter().map(|(c, v)| CellSet { column: c.to_string(), value: v.map(String::from) }).collect(),
    }
}

/// Two rows saved together; then a batch whose second row fails leaves the first unchanged too.
async fn check(app: &App, id: &str, t: TableRef, quote: &str) {
    let db = t.db.clone();
    let tbl = |s: &str| s.replace('Q', quote);
    let columns = vec!["id".to_string(), "name".to_string(), "qty".to_string()];
    let ok = Change::UpdateRows {
        table: t.clone(),
        columns: columns.clone(),
        rows: vec![edit(json!([1, "pen", 2]), &[("name", Some("pen's")), ("qty", Some("5"))]), edit(json!([2, "pad", 3]), &[("name", None)])],
    };
    let preview = change::preview(app, id, &ok).await.unwrap();
    assert_eq!(preview.sql.matches("UPDATE").count(), 2, "{}", preview.sql);
    let r = change::apply(app, id, &ok).await.unwrap();
    assert_eq!(r.affected, 2);
    assert_eq!(rows(app, id, db.as_deref(), &tbl("SELECT id, name, qty FROM QitemsQ ORDER BY id")).await, [["1", "pen's", "5"], ["2", "", "3"]].map(|r| r.map(String::from)));

    let bad = Change::UpdateRows {
        table: t.clone(),
        columns,
        rows: vec![edit(json!([1, "pen's", 5]), &[("qty", Some("9"))]), edit(json!([2, null, 3]), &[("qty", Some("-1"))])],
    };
    let e = change::apply(app, id, &bad).await.unwrap_err().to_string();
    assert!(e.contains("Row 2 of 2") && e.contains("Nothing was saved"), "{e}");
    assert_eq!(rows(app, id, db.as_deref(), &tbl("SELECT qty FROM QitemsQ WHERE id = 1")).await[0][0], "5", "rolled back");
}

#[tokio::test(flavor = "multi_thread")]
async fn sqlite_rows_saved_together() {
    let app = app("lite");
    let f = app.temp_root.parent().unwrap().join("g.sqlite3");
    rusqlite::Connection::open(&f).unwrap().execute_batch("CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, qty INTEGER CHECK (qty >= 0)); INSERT INTO items VALUES (1, 'pen', 2), (2, 'pad', 3);").unwrap();
    let id = connect::open_file(&app, f.to_str().unwrap(), "o", |_| {}).await.unwrap().id;
    check(&app, &id, TableRef { db: None, schema: None, name: "items".into() }, "\"").await;
    connect::close_all(&app).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn mysql_rows_saved_together() {
    let Some(cfg) = server("SQLSHEET_TEST_MYSQL", "mysql") else { return };
    let app = app("my");
    let id = connect::open_server(&app, cfg).await.unwrap().id;
    exec(&app, &id, None, "DROP DATABASE IF EXISTS grid_t").await;
    exec(&app, &id, None, "CREATE DATABASE grid_t").await;
    exec(&app, &id, Some("grid_t"), "CREATE TABLE items (id INT PRIMARY KEY, name VARCHAR(20), qty INT CHECK (qty >= 0)) ENGINE=InnoDB").await;
    exec(&app, &id, Some("grid_t"), "INSERT INTO items VALUES (1, 'pen', 2), (2, 'pad', 3)").await;
    check(&app, &id, TableRef { db: Some("grid_t".into()), schema: None, name: "items".into() }, "`").await;
    exec(&app, &id, None, "DROP DATABASE grid_t").await;
    connect::close_all(&app).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn postgres_rows_saved_together() {
    let Some(cfg) = server("SQLSHEET_TEST_PG", "postgres") else { return };
    let app = app("pg");
    let id = connect::open_server(&app, cfg).await.unwrap().id;
    let _ = app.sessions.get(&id).unwrap().driver.run(None, "DROP DATABASE IF EXISTS grid_t WITH (FORCE)", 0).await;
    exec(&app, &id, None, "CREATE DATABASE grid_t").await;
    exec(&app, &id, Some("grid_t"), "CREATE TABLE items (id INT PRIMARY KEY, name TEXT, qty INT CHECK (qty >= 0))").await;
    exec(&app, &id, Some("grid_t"), "INSERT INTO items VALUES (1, 'pen', 2), (2, 'pad', 3)").await;
    check(&app, &id, TableRef { db: Some("grid_t".into()), schema: Some("public".into()), name: "items".into() }, "\"").await;
    // a syntax error says where it stopped, for the editor's mark
    let e = app.sessions.get(&id).unwrap().driver.run(Some("grid_t"), "SELECT 1 FROM WHERE", 10).await.unwrap_err().to_string();
    assert!(e.ends_with("(at character 15)"), "{e}");
    app.sessions.get(&id).unwrap().driver.release_db("grid_t").await;
    let _ = app.sessions.get(&id).unwrap().driver.run(None, "DROP DATABASE grid_t WITH (FORCE)", 0).await;
    connect::close_all(&app).await;
}
