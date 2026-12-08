//! Running .sql files in a database: real mysqldump, pg_dump and SQLite dumps, a file with a
//! bad statement, and Cancel. SQLite always runs; MySQL and Postgres run when
//! SQLSHEET_TEST_MYSQL / SQLSHEET_TEST_PG are set.

use sql_sheet_lib::core::{value, QueryOutcome};
use sql_sheet_lib::drivers::ConnectConfig;
use sql_sheet_lib::services::{connect, import_sql, App};
use sql_sheet_lib::store::Store;

fn app(tag: &str) -> App {
    let dir = std::env::temp_dir().join(format!("sqlsheet-imp-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    App { sessions: Default::default(), store: Store::open(&dir.join("data")), temp_root: dir.join("temp") }
}

fn fixture(name: &str) -> String {
    format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"))
}

fn server(var: &str, driver: &str) -> Option<ConnectConfig> {
    let s = std::env::var(var).ok()?;
    let p: Vec<&str> = s.splitn(4, ':').collect();
    Some(ConnectConfig { name: driver.into(), driver: driver.into(), host: p[0].into(), port: p[1].parse().ok()?, user: p[2].into(), password: p.get(3).unwrap_or(&"").to_string(), ..Default::default() })
}

/// Text of every cell of a query's rows.
async fn rows(app: &App, id: &str, db: Option<&str>, sql: &str) -> Vec<Vec<String>> {
    let src = app.sessions.get(id).unwrap();
    match src.driver.run(db, sql, 100).await.unwrap() {
        QueryOutcome::Rows { rows, .. } => rows.iter().map(|r| r.iter().map(value::to_text).collect()).collect(),
        other => panic!("{other:?}"),
    }
}

async fn exec(app: &App, id: &str, db: Option<&str>, sql: &str) {
    app.sessions.get(id).unwrap().driver.run(db, sql, 0).await.unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn mysql_dump_with_trigger_and_foreign_key() {
    let Some(cfg) = server("SQLSHEET_TEST_MYSQL", "mysql") else { return };
    let app = app("my");
    let info = connect::open_server(&app, cfg).await.unwrap();
    exec(&app, &info.id, None, "DROP DATABASE IF EXISTS imp_dst").await;
    exec(&app, &info.id, None, "CREATE DATABASE imp_dst").await;
    let db = Some("imp_dst");
    let r = import_sql::run(&app, &info.id, db, &fixture("import_mysql.sql"), "imp1", |_| {}).await.unwrap();
    assert!(r.statements > 10, "{r:?}");
    assert_eq!(rows(&app, &info.id, db, "SELECT name FROM authors ORDER BY id").await, vec![vec!["O'Brien".to_string()], vec!["Ana \\ Souza".to_string()]]);
    assert_eq!(rows(&app, &info.id, db, "SELECT title FROM books ORDER BY id").await[0][0], "It's; a \"test\"");
    // the trigger came through its DELIMITER ;; block and works
    exec(&app, &info.id, db, "INSERT INTO books (author_id, title) VALUES (1, 'Third')").await;
    assert_eq!(rows(&app, &info.id, db, "SELECT COUNT(*) FROM audit").await[0][0], "3");
    exec(&app, &info.id, None, "DROP DATABASE imp_dst").await;
    connect::close_all(&app).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn postgres_dump_with_copy_function_and_meta_lines() {
    let Some(cfg) = server("SQLSHEET_TEST_PG", "postgres") else { return };
    let app = app("pg");
    let info = connect::open_server(&app, cfg).await.unwrap();
    let _ = app.sessions.get(&info.id).unwrap().driver.run(None, "DROP DATABASE IF EXISTS imp_dst WITH (FORCE)", 0).await;
    exec(&app, &info.id, None, "CREATE DATABASE imp_dst").await;
    let db = Some("imp_dst");
    let r = import_sql::run(&app, &info.id, db, &fixture("import_pg.sql"), "imp2", |_| {}).await.unwrap();
    assert!(r.rows >= 5, "COPY rows were added: {r:?}");
    assert_eq!(
        rows(&app, &info.id, db, "SELECT name FROM public.authors ORDER BY id").await,
        vec![vec!["O'Brien".to_string()], vec!["Ana \\ Souza".to_string()], vec!["tab\there".to_string()]]
    );
    assert_eq!(rows(&app, &info.id, db, "SELECT title, ok::text, tags::text FROM public.books ORDER BY id").await[0], vec!["It's; a \"test\"", "false", "{a,b}"]);
    assert_eq!(rows(&app, &info.id, db, "SELECT public.shout('hi')").await[0][0], "HI; !", "the $$ function came through whole");
    // serial counters were restored by the dump
    exec(&app, &info.id, db, "INSERT INTO public.authors (name) VALUES ('next')").await;
    assert_eq!(rows(&app, &info.id, db, "SELECT max(id) FROM public.authors").await[0][0], "4");
    app.sessions.get(&info.id).unwrap().driver.release_db("imp_dst").await;
    let _ = app.sessions.get(&info.id).unwrap().driver.run(None, "DROP DATABASE imp_dst WITH (FORCE)", 0).await;
    connect::close_all(&app).await;
}

/// A new SQLite file, opened like the app does, then a dump run into it.
fn new_sqlite(app: &App, name: &str) -> String {
    let dir = app.temp_root.parent().unwrap().to_path_buf();
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join(name);
    rusqlite::Connection::open(&file).unwrap().execute_batch("CREATE TABLE keep (x)").unwrap();
    file.to_string_lossy().into_owned()
}

#[tokio::test(flavor = "multi_thread")]
async fn sqlite_dump_and_stop_at_a_bad_statement() {
    let app = app("lite");
    let path = new_sqlite(&app, "target.sqlite3");
    let info = connect::open_file(&app, &path, "o1", |_| {}).await.unwrap();
    let r = import_sql::run(&app, &info.id, None, &fixture("import_sqlite.sql"), "imp3", |_| {}).await.unwrap();
    assert!(r.statements >= 5, "{r:?}");
    assert_eq!(rows(&app, &info.id, None, "SELECT name FROM authors ORDER BY id").await, vec![vec!["O'Brien".to_string()], vec!["Ana \\ Souza".to_string()]]);
    assert_eq!(rows(&app, &info.id, None, "SELECT COUNT(*) FROM sqlite_master WHERE type = 'trigger'").await[0][0], "1", "trigger kept whole");

    // a file whose second statement fails: the first stays, the third never runs
    let bad = app.temp_root.parent().unwrap().join("bad.sql");
    std::fs::write(&bad, "CREATE TABLE a (x INT);\n-- comment; with a semicolon\nINSERT INTO missing VALUES (1);\nCREATE TABLE b (y INT);\n").unwrap();
    let err = import_sql::run(&app, &info.id, None, bad.to_str().unwrap(), "imp4", |_| {}).await.unwrap_err().to_string();
    assert!(err.contains("Statement 2 failed") && err.contains("INSERT INTO missing"), "{err}");
    let names = rows(&app, &info.id, None, "SELECT name FROM sqlite_master WHERE name IN ('a','b') ORDER BY name").await;
    assert_eq!(names, vec![vec!["a".to_string()]]);

    // Cancel: a big file stops part-way
    let big = app.temp_root.parent().unwrap().join("big.sql");
    let mut text = String::from("CREATE TABLE big (n INT);\n");
    for i in 0..200_000 {
        text.push_str(&format!("INSERT INTO big VALUES ({i});\n"));
    }
    std::fs::write(&big, text).unwrap();
    let (a2, id2, big2) = (std::sync::Arc::new(app), info.id.clone(), big.to_string_lossy().into_owned());
    let runner = tokio::spawn({
        let (a, id) = (a2.clone(), id2.clone());
        async move { import_sql::run(&a, &id, None, &big2, "imp5", |_| {}).await }
    });
    tokio::time::sleep(std::time::Duration::from_millis(300)).await;
    a2.sessions.cancel_import("imp5");
    let out = runner.await.unwrap();
    assert!(out.is_err() && out.unwrap_err().to_string().to_lowercase().contains("cancel"));
    let n: u64 = rows(&a2, &id2, None, "SELECT COUNT(*) FROM big").await[0][0].parse().unwrap();
    assert!(n < 200_000, "stopped part-way at {n}");
    connect::close_all(&a2).await;
}
