//! Create and delete databases, tables and rows against real databases. SQLite always runs;
//! MySQL and Postgres run when SQLSHEET_TEST_MYSQL / SQLSHEET_TEST_PG are set.

use serde_json::json;
use sql_sheet_lib::core::change;
use sql_sheet_lib::core::query::{self, Render};
use sql_sheet_lib::core::{ColumnDef, ColumnDefault, ColumnFilter, DatabaseOptions, Driver, FilterOp, PageRequest, QueryOutcome, TableDef, TableRef};
use sql_sheet_lib::drivers::{self, sqlite::SqliteDriver, ConnectConfig};

fn server(var: &str, driver: &str) -> Option<ConnectConfig> {
    let s = std::env::var(var).ok()?;
    let p: Vec<&str> = s.splitn(4, ':').collect();
    Some(ConnectConfig { driver: driver.into(), host: p[0].into(), port: p[1].parse().ok()?, user: p[2].into(), password: p.get(3).unwrap_or(&"").to_string(), ..Default::default() })
}

async fn run(d: &dyn Driver, db: Option<&str>, sql: &str) -> u64 {
    match d.run(db, sql.trim().trim_end_matches(';'), 0).await.unwrap_or_else(|e| panic!("{sql}\n{e}")) {
        QueryOutcome::Changed { affected, .. } => affected,
        _ => 0,
    }
}

async fn count(d: &dyn Driver, t: &TableRef) -> u64 {
    let r = d.fetch(t.db.as_deref(), &format!("SELECT COUNT(*) FROM {}", d.dialect().table(t)), &[]).await.unwrap();
    r.rows[0][0].as_u64().or_else(|| r.rows[0][0].as_str().and_then(|s| s.parse().ok())).unwrap()
}

fn col(name: &str, ty: &str, len: &str) -> ColumnDef {
    ColumnDef { name: name.into(), type_name: ty.into(), length: len.into(), ..Default::default() }
}

/// `types`: integer, text, decimal, timestamp type names for this database.
async fn check(d: &dyn Driver, db: Option<&str>, types: [&str; 4]) {
    let dia = d.dialect();
    // a table with an auto id, defaults and a NULL-able column
    let mut id = col("id", types[0], "");
    id.primary = true;
    id.auto = true;
    let mut price = col("price", types[2], "10,2");
    price.default = ColumnDefault::Value("0".into());
    let mut note = col("note", types[1], if types[1] == "VARCHAR" { "60" } else { "" });
    note.nullable = true;
    note.default = ColumnDefault::Value("it's \\ fine".into());
    let mut at = col("created_at", types[3], "");
    at.default = ColumnDefault::Now;
    let name = col("name", if types[1] == "TEXT" { "TEXT" } else { "VARCHAR" }, if types[1] == "TEXT" { "" } else { "40" });
    let def = TableDef { name: "products".into(), columns: vec![id, name, price, note, at] };
    let t = dia.new_table(db, "products");
    let sql = change::create_table(dia, &t, &def).unwrap();
    run(d, t.db.as_deref(), &sql).await;

    let cols = d.columns(&t).await.unwrap();
    let c = |n: &str| cols.iter().find(|c| c.name == n).unwrap().clone();
    assert!(c("id").auto && c("id").primary, "{cols:?}");
    assert!(!c("name").nullable && c("note").nullable, "{cols:?}");
    for n in ["a", "b", "c", "d"] {
        let ins = query::insert(dia, &t, &cols, &[("name".into(), Some(n.into()))], Render::Run);
        run(d, t.db.as_deref(), &ins).await;
    }
    let page = d.fetch(t.db.as_deref(), &format!("SELECT * FROM {} ORDER BY {}", dia.table(&t), dia.quote("id")), &[]).await.unwrap();
    let note_at = page.columns.iter().position(|x| x == "note").unwrap();
    assert_eq!(sql_sheet_lib::core::value::to_text(&page.rows[0][note_at]), "it's \\ fine", "default text kept exactly");

    // edit one cell, found by its primary key: text with a quote and a backslash, then NULL
    let note = |p: &sql_sheet_lib::core::Rows, r: usize| sql_sheet_lib::core::value::to_text(&p.rows[r][note_at]);
    let plan = change::update_cell(dia, &t, &cols, &page.columns, &page.rows[1], "note", Some("O'Neil \\ ok"), Render::Run).unwrap();
    assert!(plan.how.contains("primary key"));
    assert_eq!(run(d, t.db.as_deref(), &plan.statements[0]).await, 1);
    let readable = change::update_cell(dia, &t, &cols, &page.columns, &page.rows[1], "price", Some("12.5"), Render::Readable).unwrap();
    assert!(readable.statements[0].starts_with("UPDATE") && readable.statements[0].contains("= 12.5"), "{}", readable.statements[0]);
    assert!(change::update_cell(dia, &t, &cols, &page.columns, &page.rows[1], "price", Some("abc"), Render::Run).is_err(), "numbers only");
    let after = d.fetch(t.db.as_deref(), &format!("SELECT * FROM {} ORDER BY {}", dia.table(&t), dia.quote("id")), &[]).await.unwrap();
    assert_eq!(note(&after, 1), "O'Neil \\ ok");
    assert_eq!(note(&after, 0), note(&page, 0), "other rows untouched");
    let plan = change::update_cell(dia, &t, &cols, &after.columns, &after.rows[1], "note", None, Render::Run).unwrap();
    run(d, t.db.as_deref(), &plan.statements[0]).await;
    let after = d.fetch(t.db.as_deref(), &format!("SELECT * FROM {} ORDER BY {}", dia.table(&t), dia.quote("id")), &[]).await.unwrap();
    assert!(after.rows[1][note_at].is_null());

    // delete two picked rows by primary key
    let picked = vec![page.rows[0].clone(), page.rows[2].clone()];
    let plan = change::delete_rows(dia, &t, &cols, &page.columns, &picked, Render::Run).unwrap();
    assert!(plan.how.contains("primary key"));
    for s in &plan.statements {
        run(d, t.db.as_deref(), s).await;
    }
    assert_eq!(count(d, &t).await, 2);

    // delete every row matching a filter
    let req = PageRequest { column_filters: vec![ColumnFilter { column: "name".into(), op: FilterOp::Equals, value: "d".into(), value2: String::new() }], ..Default::default() };
    run(d, t.db.as_deref(), &change::delete_matching(dia, &t, &cols, &req, Render::Run).unwrap()).await;
    assert_eq!(count(d, &t).await, 1);

    // empty, then drop
    run(d, t.db.as_deref(), &change::empty_table(dia, &t)).await;
    assert_eq!(count(d, &t).await, 0);
    run(d, t.db.as_deref(), &change::drop_table(dia, &t)).await;
    assert!(d.columns(&t).await.map(|c| c.is_empty()).unwrap_or(true));

    // a table without a primary key, with two identical rows: deleting one keeps the other
    let def = TableDef { name: "log".into(), columns: vec![col("msg", types[1], if types[1] == "TEXT" { "" } else { "40" }), { let mut n = col("n", types[0], ""); n.nullable = true; n }] };
    let t = dia.new_table(db, "log");
    run(d, t.db.as_deref(), &change::create_table(dia, &t, &def).unwrap()).await;
    let cols = d.columns(&t).await.unwrap();
    for (m, n) in [("same", None), ("same", None), ("other", Some("2"))] {
        let ins = query::insert(dia, &t, &cols, &[("msg".into(), Some(m.into())), ("n".into(), n.map(String::from))], Render::Run);
        run(d, t.db.as_deref(), &ins).await;
    }
    let names = vec!["msg".to_string(), "n".to_string()];
    // without a key, an edit changes only one of two identical rows
    let plan = change::update_cell(dia, &t, &cols, &names, &[json!("other"), json!(2)], "n", Some("3"), Render::Run).unwrap();
    assert!(plan.how.contains("no primary key"));
    assert_eq!(run(d, t.db.as_deref(), &plan.statements[0]).await, 1, "{}", plan.statements[0]);
    let plan = change::update_cell(dia, &t, &cols, &names, &[json!("same"), json!(null)], "n", Some("7"), Render::Run).unwrap();
    assert_eq!(run(d, t.db.as_deref(), &plan.statements[0]).await, 1, "{}", plan.statements[0]);
    let plan = change::update_cell(dia, &t, &cols, &names, &[json!("same"), json!(7)], "n", None, Render::Run).unwrap();
    run(d, t.db.as_deref(), &plan.statements[0]).await;
    let plan = change::delete_rows(dia, &t, &cols, &names, &[vec![json!("same"), json!(null)]], Render::Run).unwrap();
    assert!(plan.how.contains("no primary key"));
    for s in &plan.statements {
        assert_eq!(run(d, t.db.as_deref(), s).await, 1, "{s}");
    }
    assert_eq!(count(d, &t).await, 2);
    run(d, t.db.as_deref(), &change::drop_table(dia, &t)).await;
}

#[tokio::test]
async fn sqlite_changes() {
    let dir = std::env::temp_dir().join(format!("sqlsheet-changes-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("c.sqlite3");
    let _ = std::fs::remove_file(&file);
    rusqlite::Connection::open(&file).unwrap().execute_batch("CREATE TABLE other (x)").unwrap();
    let d = SqliteDriver::open(file.to_str().unwrap(), false, false).await.unwrap();
    check(&d, Some("main"), ["INTEGER", "TEXT", "NUMERIC", "TEXT"]).await;
    assert!(change::create_database(d.dialect(), "x", &DatabaseOptions::default()).is_err());
    d.close().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn mysql_changes() {
    let Some(cfg) = server("SQLSHEET_TEST_MYSQL", "mysql") else { return };
    let d = drivers::connect(&cfg, None).await.expect("connect");
    let dia = d.dialect();
    let _ = d.run(None, "DROP DATABASE IF EXISTS sqlsheet_new", 0).await;
    let o = DatabaseOptions { charset: "utf8mb4".into(), collation: "utf8mb4_unicode_ci".into(), ..Default::default() };
    run(d.as_ref(), None, &change::create_database(dia, "sqlsheet_new", &o).unwrap()).await;
    assert!(d.databases().await.unwrap().contains(&"sqlsheet_new".to_string()));
    check(d.as_ref(), Some("sqlsheet_new"), ["INT", "VARCHAR", "DECIMAL", "DATETIME"]).await;
    run(d.as_ref(), None, &change::drop_database(dia, "sqlsheet_new").unwrap()).await;
    assert!(!d.databases().await.unwrap().contains(&"sqlsheet_new".to_string()));
}

#[tokio::test]
async fn postgres_changes() {
    let Some(cfg) = server("SQLSHEET_TEST_PG", "postgres") else { return };
    let d = drivers::connect(&cfg, None).await.expect("connect");
    let dia = d.dialect();
    let _ = d.run(None, "DROP DATABASE IF EXISTS sqlsheet_new WITH (FORCE)", 0).await;
    let o = DatabaseOptions { encoding: "UTF8".into(), ..Default::default() };
    run(d.as_ref(), None, &change::create_database(dia, "sqlsheet_new", &o).unwrap()).await;
    check(d.as_ref(), Some("sqlsheet_new"), ["integer", "varchar", "numeric", "timestamp"]).await;
    // dropping a database the app has open: its connections are let go first
    d.release_db("sqlsheet_new").await;
    run(d.as_ref(), None, &change::drop_database(dia, "sqlsheet_new").unwrap()).await;
    assert!(!d.databases().await.unwrap().contains(&"sqlsheet_new".to_string()));
}
