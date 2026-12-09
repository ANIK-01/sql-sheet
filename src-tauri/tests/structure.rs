//! The structure tab against real databases: columns, comments, indexes, foreign keys.
//! SQLite always runs; MySQL and Postgres run when SQLSHEET_TEST_MYSQL / SQLSHEET_TEST_PG are set.

use sql_sheet_lib::core::{Driver, TableRef, TableStructure};
use sql_sheet_lib::drivers::{self, sqlite::SqliteDriver, ConnectConfig};

fn server(var: &str, driver: &str) -> Option<ConnectConfig> {
    let s = std::env::var(var).ok()?;
    let p: Vec<&str> = s.splitn(4, ':').collect();
    Some(ConnectConfig { driver: driver.into(), host: p[0].into(), port: p[1].parse().ok()?, user: p[2].into(), password: p.get(3).unwrap_or(&"").to_string(), ..Default::default() })
}

async fn exec(d: &dyn Driver, db: Option<&str>, sql: &str) {
    for s in sql.split(";\n").map(str::trim).filter(|s| !s.is_empty()) {
        d.run(db, s.trim_end_matches(';'), 0).await.unwrap_or_else(|e| panic!("{s}\n{e}"));
    }
}

fn check(s: &TableStructure, comments: bool) {
    let names: Vec<&str> = s.columns.iter().map(|c| c.column.name.as_str()).collect();
    assert_eq!(names, ["id", "customer_id", "code", "total"]);
    let pk = s.indexes.iter().find(|i| i.primary).expect("primary key");
    assert_eq!(pk.columns, ["id"]);
    let code = s.indexes.iter().find(|i| i.columns == ["code"]).expect("unique index on code");
    assert!(code.unique && !code.primary);
    let multi = s.indexes.iter().find(|i| i.columns.len() == 2).expect("two-column index");
    assert_eq!(multi.columns, ["customer_id", "total"]);
    assert_eq!(s.foreign_keys.len(), 1);
    assert_eq!(s.foreign_keys[0].columns, ["customer_id"]);
    assert!(s.foreign_keys[0].ref_table.ends_with("people"), "{}", s.foreign_keys[0].ref_table);
    assert_eq!(s.foreign_keys[0].ref_columns, ["id"]);
    assert_eq!(s.has_comments, comments);
    if comments {
        assert_eq!(s.comment, "Customer orders");
        assert_eq!(s.columns[3].comment, "Incl. tax, it's USD");
        assert_eq!(s.columns[0].comment, "");
    }
    assert!(!s.columns[0].extra.is_empty(), "id fills itself: {:?}", s.columns[0].extra);
}

#[tokio::test]
async fn sqlite_structure() {
    let dir = std::env::temp_dir().join(format!("sqlsheet-structure-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("s.sqlite3");
    let _ = std::fs::remove_file(&file);
    rusqlite::Connection::open(&file)
        .unwrap()
        .execute_batch(
            "CREATE TABLE people (id INTEGER PRIMARY KEY);
             CREATE TABLE orders (id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER REFERENCES people (id), code TEXT UNIQUE, total NUMERIC);
             CREATE INDEX by_customer ON orders (customer_id, total);",
        )
        .unwrap();
    let d = SqliteDriver::open(file.to_str().unwrap(), false, false).await.unwrap();
    check(&d.structure(&TableRef { db: None, schema: None, name: "orders".into() }).await.unwrap(), false);
    d.close().await;
    let _ = std::fs::remove_dir_all(&dir);
}

#[tokio::test]
async fn mysql_structure() {
    let Some(cfg) = server("SQLSHEET_TEST_MYSQL", "mysql") else { return };
    let d = drivers::connect(&cfg, None).await.unwrap();
    exec(d.as_ref(), None, "DROP DATABASE IF EXISTS sqlsheet_st;\nCREATE DATABASE sqlsheet_st").await;
    exec(
        d.as_ref(),
        None,
        "CREATE TABLE sqlsheet_st.people (id INT PRIMARY KEY);
         CREATE TABLE sqlsheet_st.orders (id INT AUTO_INCREMENT PRIMARY KEY, customer_id INT, code VARCHAR(10) UNIQUE,
            total DECIMAL(9,2) COMMENT 'Incl. tax, it''s USD', KEY by_customer (customer_id, total),
            FOREIGN KEY (customer_id) REFERENCES sqlsheet_st.people (id)) COMMENT 'Customer orders'",
    )
    .await;
    check(&d.structure(&TableRef { db: Some("sqlsheet_st".into()), schema: None, name: "orders".into() }).await.unwrap(), true);
    exec(d.as_ref(), None, "DROP DATABASE sqlsheet_st").await;
}

#[tokio::test]
async fn postgres_structure() {
    let Some(cfg) = server("SQLSHEET_TEST_PG", "postgres") else { return };
    let d = drivers::connect(&cfg, None).await.unwrap();
    let _ = d.run(None, "DROP DATABASE IF EXISTS sqlsheet_st WITH (FORCE)", 0).await;
    exec(d.as_ref(), None, "CREATE DATABASE sqlsheet_st").await;
    let db = Some("sqlsheet_st");
    exec(
        d.as_ref(),
        db,
        "CREATE TABLE people (id INT PRIMARY KEY);
         CREATE TABLE orders (id SERIAL PRIMARY KEY, customer_id INT REFERENCES people (id), code VARCHAR(10) UNIQUE, total NUMERIC(9,2));
         CREATE INDEX by_customer ON orders (customer_id, total);
         COMMENT ON TABLE orders IS 'Customer orders';
         COMMENT ON COLUMN orders.total IS 'Incl. tax, it''s USD'",
    )
    .await;
    check(&d.structure(&TableRef { db: db.map(String::from), schema: Some("public".into()), name: "orders".into() }).await.unwrap(), true);
    d.release_db("sqlsheet_st").await;
    let _ = d.run(None, "DROP DATABASE sqlsheet_st WITH (FORCE)", 0).await;
}
