//! The structure tab against real databases: columns, comments, indexes, foreign keys.
//! SQLite always runs; MySQL and Postgres run when SQLSHEET_TEST_MYSQL / SQLSHEET_TEST_PG are set.

use sql_sheet_lib::core::{AlterOp, ColumnSpec, Driver, TableRef, TableStructure};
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
    let t = TableRef { db: None, schema: None, name: "orders".into() };
    check(&d.structure(&t).await.unwrap(), false);
    // SQLite renames, adds and drops, but can't change a type in place
    let before = d.structure(&t).await.unwrap();
    let mut code = spec(&before, "code");
    code.type_name = "INTEGER".into();
    assert!(d.dialect().alter_table(&t, &before, &[AlterOp::Change { column: "code".into(), to: code }]).is_err());
    let mut total = spec(&before, "total");
    total.name = "amount".into();
    let sql = d.dialect().alter_table(&t, &before, &[AlterOp::Change { column: "total".into(), to: total }, AlterOp::Add { to: ColumnSpec { name: "note".into(), type_name: "TEXT".into(), nullable: true, default_sql: Some("'n/a'".into()), comment: String::new(), auto: false } }]).unwrap();
    for s in &sql {
        d.run(None, s.trim_end_matches(';'), 0).await.unwrap();
    }
    let names: Vec<String> = d.structure(&t).await.unwrap().columns.into_iter().map(|c| c.column.name).collect();
    assert_eq!(names, ["id", "customer_id", "code", "amount", "note"]);
    indexes(&d, &t).await;
    table_options(&d, &t, false).await;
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
    let t = TableRef { db: Some("sqlsheet_st".into()), schema: None, name: "orders".into() };
    check(&d.structure(&t).await.unwrap(), true);
    edit(d.as_ref(), &t, "varchar(40)", true).await;
    indexes(d.as_ref(), &t).await;
    foreign_keys(d.as_ref(), &t).await;
    table_options(d.as_ref(), &t, true).await;
    move_columns(d.as_ref(), &t).await;
    exec(d.as_ref(), None, "CREATE TABLE sqlsheet_st.autot (n INT NOT NULL, x INT)").await;
    let a = TableRef { db: Some("sqlsheet_st".into()), schema: None, name: "autot".into() };
    auto(d.as_ref(), &a).await;
    let s = d.structure(&a).await.unwrap();
    let mut n = spec(&s, "n");
    n.auto = true;
    let mut x = spec(&s, "x");
    x.auto = true;
    assert!(d.dialect().alter_table(&a, &s, &[AlterOp::Change { column: "n".into(), to: n }, AlterOp::Change { column: "x".into(), to: x }]).is_err(), "one per table on MySQL");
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
    let t = TableRef { db: db.map(String::from), schema: Some("public".into()), name: "orders".into() };
    check(&d.structure(&t).await.unwrap(), true);
    edit(d.as_ref(), &t, "character varying(40)", true).await;
    indexes(d.as_ref(), &t).await;
    foreign_keys(d.as_ref(), &t).await;
    table_options(d.as_ref(), &t, false).await;
    exec(d.as_ref(), db, "CREATE TABLE autot (n INT NOT NULL, x INT)").await;
    auto(d.as_ref(), &TableRef { db: db.map(String::from), schema: Some("public".into()), name: "autot".into() }).await;
    d.release_db("sqlsheet_st").await;
    let _ = d.run(None, "DROP DATABASE sqlsheet_st WITH (FORCE)", 0).await;
}

fn spec(s: &TableStructure, name: &str) -> ColumnSpec {
    let c = s.columns.iter().find(|c| c.column.name == name).unwrap();
    ColumnSpec { name: c.column.name.clone(), type_name: c.column.type_name.clone(), nullable: c.column.nullable, default_sql: c.default_sql.clone(), comment: c.comment.clone(), auto: sql_sheet_lib::core::alter::is_auto(c) }
}

/// Rename, change type/NULL/default/comment, add and drop columns, table comment; then read back.
async fn edit(d: &dyn Driver, t: &TableRef, text_type: &str, comments: bool) {
    let dia = d.dialect();
    let before = d.structure(t).await.unwrap();
    let mut total = spec(&before, "total");
    total.name = "amount".into();
    total.default_sql = Some("1.5".into());
    total.comment = if comments { "Paid, it's \\ tax".into() } else { String::new() };
    total.nullable = false;
    let mut code = spec(&before, "code");
    code.type_name = text_type.into();
    let ops = vec![
        AlterOp::Change { column: "total".into(), to: total },
        AlterOp::Change { column: "code".into(), to: code },
        AlterOp::Add { to: ColumnSpec { name: "note".into(), type_name: text_type.into(), nullable: true, default_sql: Some("'n/a'".into()), comment: String::new(), auto: false } },
    ];
    let ops: Vec<AlterOp> = if comments { ops.into_iter().chain([AlterOp::TableComment { comment: "Renamed".into() }]).collect() } else { ops };
    let sql = dia.alter_table(t, &before, &ops).unwrap();
    for s in &sql {
        d.run(t.db.as_deref(), s.trim_end_matches(';'), 0).await.unwrap_or_else(|e| panic!("{s}\n{e}"));
    }
    let after = d.structure(t).await.unwrap();
    let names: Vec<&str> = after.columns.iter().map(|c| c.column.name.as_str()).collect();
    assert_eq!(names, ["id", "customer_id", "code", "amount", "note"], "{sql:?}");
    let amount = after.columns.iter().find(|c| c.column.name == "amount").unwrap();
    assert!(!amount.column.nullable);
    assert!(amount.default_sql.as_deref().unwrap_or_default().contains("1.5"), "{:?}", amount.default_sql);
    assert!(after.columns[0].extra.len() > 0, "id still fills itself");
    if comments {
        assert_eq!(amount.comment, "Paid, it's \\ tax");
        assert_eq!(after.comment, "Renamed");
    }
    // nothing changed when the same structure comes back; a drop removes the column
    let sql = dia.alter_table(t, &after, &[AlterOp::Drop { column: "note".into() }]).unwrap();
    d.run(t.db.as_deref(), sql[0].trim_end_matches(';'), 0).await.unwrap();
    assert_eq!(d.structure(t).await.unwrap().columns.len(), 4);
    // two columns with one name are refused before anything runs
    let mut dup = spec(&after, "code");
    dup.name = "amount".into();
    assert!(dia.alter_table(t, &after, &[AlterOp::Change { column: "code".into(), to: dup }]).is_err());
}

/// Add a two-column index with one column sorted high first, a unique one; then drop them.
async fn indexes(d: &dyn Driver, t: &TableRef) {
    let dia = d.dialect();
    let run = |sql: Vec<String>| async move {
        for s in sql {
            d.run(t.db.as_deref(), s.trim_end_matches(';'), 0).await.unwrap_or_else(|e| panic!("{s}\n{e}"));
        }
    };
    let before = d.structure(t).await.unwrap();
    run(dia
        .alter_table(t, &before, &[
            AlterOp::AddIndex { name: "by_two".into(), index_type: "index".into(), columns: vec!["customer_id".into(), "id DESC".into()] },
            AlterOp::AddIndex { name: "one_code".into(), index_type: "unique".into(), columns: vec!["customer_id".into(), "code".into()] },
        ])
        .unwrap())
    .await;
    let after = d.structure(t).await.unwrap();
    let two = after.indexes.iter().find(|i| i.name == "by_two").expect("by_two");
    assert_eq!(two.columns, ["customer_id", "id DESC"]);
    assert!(!two.unique);
    assert!(after.indexes.iter().find(|i| i.name == "one_code").unwrap().unique);
    run(dia.alter_table(t, &after, &[AlterOp::DropIndex { name: "by_two".into() }, AlterOp::DropIndex { name: "one_code".into() }]).unwrap()).await;
    let again = d.structure(t).await.unwrap();
    assert!(!again.indexes.iter().any(|i| i.name == "by_two" || i.name == "one_code"));
    assert!(dia.alter_table(t, &again, &[AlterOp::DropIndex { name: "nope".into() }]).is_err());
}

/// Change a foreign key's ON DELETE (drop and add again), then remove it.
async fn foreign_keys(d: &dyn Driver, t: &TableRef) {
    let dia = d.dialect();
    let before = d.structure(t).await.unwrap();
    let f = before.foreign_keys[0].clone();
    assert!(!f.on_delete.is_empty(), "rules are read");
    let ops = [
        AlterOp::DropForeignKey { name: f.name.clone() },
        AlterOp::AddForeignKey { name: "to_people".into(), columns: f.columns.clone(), ref_table: f.ref_table.clone(), ref_schema: f.ref_schema.clone(), ref_columns: f.ref_columns.clone(), on_delete: "CASCADE".into(), on_update: "NO ACTION".into() },
    ];
    for s in dia.alter_table(t, &before, &ops).unwrap() {
        d.run(t.db.as_deref(), s.trim_end_matches(';'), 0).await.unwrap_or_else(|e| panic!("{s}\n{e}"));
    }
    let after = d.structure(t).await.unwrap();
    assert_eq!(after.foreign_keys.len(), 1);
    assert_eq!((after.foreign_keys[0].name.as_str(), after.foreign_keys[0].on_delete.as_str()), ("to_people", "CASCADE"));
    assert!(dia.alter_table(t, &after, &[AlterOp::AddForeignKey { name: "x".into(), columns: vec!["id".into()], ref_table: "people".into(), ref_schema: String::new(), ref_columns: vec![], on_delete: "CASCADE".into(), on_update: "CASCADE".into() }]).is_err(), "column counts must match");
    assert!(dia.alter_table(t, &after, &[AlterOp::AddForeignKey { name: "x".into(), columns: vec!["id".into()], ref_table: "people".into(), ref_schema: String::new(), ref_columns: vec!["id".into()], on_delete: "DROP TABLE".into(), on_update: "CASCADE".into() }]).is_err(), "only known actions");
    for s in dia.alter_table(t, &after, &[AlterOp::DropForeignKey { name: "to_people".into() }]).unwrap() {
        d.run(t.db.as_deref(), s.trim_end_matches(';'), 0).await.unwrap();
    }
    assert!(d.structure(t).await.unwrap().foreign_keys.is_empty());
}

/// Rename the table and back; MySQL also engine, collation and next ID.
async fn table_options(d: &dyn Driver, t: &TableRef, mysql: bool) {
    let dia = d.dialect();
    let run = |sql: Vec<String>, db: Option<String>| async move {
        for s in sql {
            d.run(db.as_deref(), s.trim_end_matches(';'), 0).await.unwrap_or_else(|e| panic!("{s}\n{e}"));
        }
    };
    let before = d.structure(t).await.unwrap();
    let mut ops = vec![];
    if mysql {
        assert!(!before.options.engines.is_empty() && !before.options.collations.is_empty() && !before.options.engine.is_empty());
        ops.extend([
            AlterOp::SetEngine { engine: "MyISAM".into() },
            AlterOp::SetCollation { collation: "utf8mb4_unicode_ci".into() },
            AlterOp::SetAutoIncrement { value: 500 },
        ]);
    }
    ops.push(AlterOp::RenameTable { to: "orders2".into() });
    run(dia.alter_table(t, &before, &ops).unwrap(), t.db.clone()).await;
    let moved = TableRef { name: "orders2".into(), ..t.clone() };
    let after = d.structure(&moved).await.unwrap();
    assert_eq!(after.columns.len(), before.columns.len());
    if mysql {
        assert_eq!((after.options.engine.as_str(), after.options.collation.as_str(), after.options.auto_increment), ("MyISAM", "utf8mb4_unicode_ci", Some(500)));
        assert!(dia.alter_table(&moved, &after, &[AlterOp::SetEngine { engine: "x; DROP TABLE y".into() }]).is_err(), "names only");
    } else {
        assert!(dia.alter_table(&moved, &after, &[AlterOp::SetEngine { engine: "InnoDB".into() }]).is_err());
    }
    assert!(dia.alter_table(&moved, &after, &[AlterOp::RenameTable { to: "a".into() }, AlterOp::TableComment { comment: String::new() }]).is_err(), "rename goes last");
    run(dia.alter_table(&moved, &after, &[AlterOp::RenameTable { to: t.name.clone() }]).unwrap(), t.db.clone()).await;
    assert_eq!(d.structure(t).await.unwrap().columns.len(), before.columns.len());
}

/// MySQL: move a column first, then after another; everything else about it stays.
async fn move_columns(d: &dyn Driver, t: &TableRef) {
    let dia = d.dialect();
    let names = |s: &TableStructure| s.columns.iter().map(|c| c.column.name.clone()).collect::<Vec<_>>();
    let before = d.structure(t).await.unwrap();
    let last = before.columns.last().unwrap().column.name.clone();
    let spec_last = spec(&before, &last);
    let ops = [AlterOp::MoveColumn { column: Some(last.clone()), to: spec_last.clone(), after: None }];
    for s in dia.alter_table(t, &before, &ops).unwrap() {
        d.run(t.db.as_deref(), s.trim_end_matches(';'), 0).await.unwrap_or_else(|e| panic!("{s}\n{e}"));
    }
    let after = d.structure(t).await.unwrap();
    assert_eq!(names(&after)[0], last);
    let moved = after.columns.iter().find(|c| c.column.name == last).unwrap();
    assert_eq!((moved.comment.as_str(), moved.default_sql.clone()), (spec_last.comment.as_str(), spec_last.default_sql.clone()), "only the place changes");
    let ops = [AlterOp::MoveColumn { column: Some(last.clone()), to: spec(&after, &last), after: Some(before.columns[before.columns.len() - 2].column.name.clone()) }];
    for s in dia.alter_table(t, &after, &ops).unwrap() {
        d.run(t.db.as_deref(), s.trim_end_matches(';'), 0).await.unwrap();
    }
    assert_eq!(names(&d.structure(t).await.unwrap()), names(&before), "back where it was");
}

/// Switch a column to fill itself (auto increment / identity) and back; new rows continue after
/// the highest value already there.
async fn auto(d: &dyn Driver, t: &TableRef) {
    let dia = d.dialect();
    let table = dia.table(t);
    let db = t.db.as_deref();
    d.run(db, &format!("INSERT INTO {table} (n, x) VALUES (5, 1)"), 0).await.unwrap();
    let before = d.structure(t).await.unwrap();
    let mut n = spec(&before, "n");
    n.auto = true;
    for s in dia.alter_table(t, &before, &[AlterOp::Change { column: "n".into(), to: n }]).unwrap() {
        d.run(db, s.trim_end_matches(';'), 0).await.unwrap_or_else(|e| panic!("{s}\n{e}"));
    }
    let after = d.structure(t).await.unwrap();
    assert!(sql_sheet_lib::core::alter::is_auto(&after.columns[0]), "{:?}", after.columns[0].extra);
    d.run(db, &format!("INSERT INTO {table} (x) VALUES (2)"), 0).await.unwrap();
    let max = d.fetch(db, &format!("SELECT MAX(n) FROM {table}"), &[]).await.unwrap();
    assert_eq!(sql_sheet_lib::core::value::to_text(&max.rows[0][0]), "6");
    let mut x = spec(&after, "x");
    x.auto = true;
    let both = dia.alter_table(t, &after, &[AlterOp::Change { column: "x".into(), to: x }]);
    let mut off = spec(&after, "n");
    off.auto = false;
    for s in dia.alter_table(t, &after, &[AlterOp::Change { column: "n".into(), to: off }]).unwrap() {
        d.run(db, s.trim_end_matches(';'), 0).await.unwrap_or_else(|e| panic!("{s}\n{e}"));
    }
    assert!(!sql_sheet_lib::core::alter::is_auto(&d.structure(t).await.unwrap().columns[0]));
    both.map(|_| ()).unwrap_or(())
}
