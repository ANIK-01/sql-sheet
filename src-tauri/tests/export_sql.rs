//! SQL dumps loaded back: every table, value, key, counter, view and trigger must come
//! through. SQLite always runs; MySQL and Postgres run when SQLSHEET_TEST_MYSQL /
//! SQLSHEET_TEST_PG are set (host:port:user:password).

use sql_sheet_lib::core::{value, QueryOutcome, TableKind, TableRef};
use sql_sheet_lib::drivers::ConnectConfig;
use sql_sheet_lib::services::export_sql::{self, DumpOptions};
use sql_sheet_lib::services::{connect, import_sql, App};
use sql_sheet_lib::store::Store;

fn app(tag: &str) -> App {
    let dir = std::env::temp_dir().join(format!("sqlsheet-dump-{tag}-{}", std::process::id()));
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
    let src = app.sessions.get(id).unwrap();
    match src.driver.run(db, sql, 100_000).await.unwrap_or_else(|e| panic!("{sql}: {e}")) {
        QueryOutcome::Rows { rows, .. } => rows.iter().map(|r| r.iter().map(value::to_text).collect()).collect(),
        other => panic!("{other:?}"),
    }
}

async fn exec(app: &App, id: &str, db: Option<&str>, sql: &str) {
    app.sessions.get(id).unwrap().driver.run(db, sql, 0).await.unwrap_or_else(|e| panic!("{sql}: {e}"));
}

/// Every table and view of `db`.
async fn everything(app: &App, id: &str, db: &str) -> Vec<TableRef> {
    app.sessions.get(id).unwrap().driver.tables(db).await.unwrap().into_iter().map(|t| t.table).collect()
}

fn full(tables: Vec<TableRef>) -> DumpOptions {
    DumpOptions { tables, structure: true, data: true, drop: true, create_database: false, objects: true, rows_per_insert: 100 }
}

/// The same queries give the same answers in both databases.
async fn same(app: &App, id: &str, a: Option<&str>, b: Option<&str>, queries: &[&str]) {
    for q in queries {
        assert_eq!(rows(app, id, a, q).await, rows(app, id, b, q).await, "{q}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn mysql_dump_loads_back() {
    let Some(cfg) = server("SQLSHEET_TEST_MYSQL", "mysql") else { return };
    let app = app("my");
    let id = connect::open_server(&app, cfg).await.unwrap().id;
    for db in ["dmp_src", "dmp_dst"] {
        exec(&app, &id, None, &format!("DROP DATABASE IF EXISTS {db}")).await;
        exec(&app, &id, None, &format!("CREATE DATABASE {db}")).await;
    }
    let src = Some("dmp_src");
    for sql in [
        "CREATE TABLE authors (id INT AUTO_INCREMENT PRIMARY KEY, name VARCHAR(50) NOT NULL, bio TEXT, born DATE, score DECIMAL(8,2),
            active TINYINT(1) DEFAULT 1, pic BLOB, flags BIT(3), shout VARCHAR(60) AS (CONCAT(name, '!')) VIRTUAL, UNIQUE KEY (name))",
        "CREATE TABLE books (id INT AUTO_INCREMENT PRIMARY KEY, author_id INT, title VARCHAR(100), KEY (title),
            FOREIGN KEY (author_id) REFERENCES authors (id))",
        "CREATE TABLE audit (n INT)",
        "CREATE TABLE big (n INT PRIMARY KEY, label VARCHAR(20))",
        "CREATE TRIGGER books_ai AFTER INSERT ON books FOR EACH ROW BEGIN INSERT INTO audit VALUES (NEW.id); INSERT INTO audit VALUES (-NEW.id); END",
        "CREATE VIEW b_view AS SELECT name FROM a_view",
        "CREATE PROCEDURE twice() BEGIN SELECT 1; SELECT 2; END",
    ] {
        if sql.contains("b_view") {
            exec(&app, &id, src, "CREATE VIEW a_view AS SELECT `dmp_src`.authors.name FROM `dmp_src`.authors").await;
        }
        exec(&app, &id, src, sql).await;
    }
    exec(&app, &id, src, "INSERT INTO authors (name, bio, born, score, active, pic, flags) VALUES
        ('O''Brien', 'back\\\\slash; \"quoted\"\\nnext line', '2024-02-29', 12.50, 0, X'00FF10', b'101'),
        ('日本 ✓', NULL, NULL, NULL, 1, REPEAT(X'00AB', 300), NULL)").await;
    exec(&app, &id, src, "INSERT INTO books (author_id, title) VALUES (2, 'It''s; a test'), (1, NULL)").await;
    exec(&app, &id, src, "INSERT INTO big WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s WHERE n < 1000) SELECT n, CONCAT('row ', n) FROM s").await;

    let path = app.temp_root.with_file_name("my.sql");
    let tables = everything(&app, &id, "dmp_src").await;
    let info = export_sql::dump(&app, &id, "dmp_src", &full(tables), path.to_str().unwrap(), "d1", |_| {}).await.unwrap();
    assert_eq!((info.tables, info.views, info.rows), (4, 2, 1008), "{info:?}");
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(!text.contains("DEFINER") && !text.contains("`dmp_src`."), "no account or database names:\n{text}");
    assert!(text.find("CREATE VIEW `a_view`").unwrap() < text.find("CREATE VIEW `b_view`").unwrap());

    let dst = Some("dmp_dst");
    import_sql::run(&app, &id, dst, path.to_str().unwrap(), "i1", |_| {}).await.unwrap();
    same(&app, &id, src, dst, &[
        "SELECT id, name, bio, born, score, active, HEX(pic), flags + 0, shout FROM authors ORDER BY id",
        "SELECT * FROM books ORDER BY id",
        "SELECT COUNT(*), SUM(n), MAX(label) FROM big",
        "SELECT * FROM audit ORDER BY n",
        "SELECT * FROM b_view ORDER BY name",
        "SELECT INDEX_NAME, COLUMN_NAME FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, INDEX_NAME",
        "SELECT COUNT(*) FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE()",
    ])
    .await;
    // counters, trigger and procedure work in the copy
    exec(&app, &id, dst, "INSERT INTO books (author_id, title) VALUES (1, 'new')").await;
    assert_eq!(rows(&app, &id, dst, "SELECT MAX(id), (SELECT COUNT(*) FROM audit) FROM books").await[0], ["3", "6"], "the trigger runs once per new row");
    assert_eq!(rows(&app, &id, dst, "SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = 'dmp_dst'").await[0][0], "1");

    // data only, two tables, one row per INSERT: loads into the tables already there
    exec(&app, &id, dst, "DELETE FROM books").await;
    exec(&app, &id, dst, "DELETE FROM big").await;
    let some = vec![TableRef { db: Some("dmp_src".into()), schema: None, name: "big".into() }, TableRef { db: Some("dmp_src".into()), schema: None, name: "books".into() }];
    let opts = DumpOptions { structure: false, objects: false, rows_per_insert: 1, ..full(some) };
    export_sql::dump(&app, &id, "dmp_src", &opts, path.to_str().unwrap(), "d2", |_| {}).await.unwrap();
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(!text.contains("CREATE") && text.matches("INSERT INTO").count() == 1002);
    import_sql::run(&app, &id, dst, path.to_str().unwrap(), "i2", |_| {}).await.unwrap();
    same(&app, &id, src, dst, &["SELECT COUNT(*), SUM(n) FROM big", "SELECT * FROM books ORDER BY id"]).await;

    for db in ["dmp_src", "dmp_dst"] {
        exec(&app, &id, None, &format!("DROP DATABASE {db}")).await;
    }
    connect::close_all(&app).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn postgres_dump_loads_back() {
    let Some(cfg) = server("SQLSHEET_TEST_PG", "postgres") else { return };
    let app = app("pg");
    let id = connect::open_server(&app, cfg).await.unwrap().id;
    for db in ["dmp_src", "dmp_dst"] {
        let _ = app.sessions.get(&id).unwrap().driver.run(None, &format!("DROP DATABASE IF EXISTS {db} WITH (FORCE)"), 0).await;
        exec(&app, &id, None, &format!("CREATE DATABASE {db}")).await;
    }
    let src = Some("dmp_src");
    exec(&app, &id, src, "
        CREATE TYPE mood AS ENUM ('sad', 'ok', 'happy');
        CREATE SCHEMA sales;
        CREATE TABLE authors (id SERIAL PRIMARY KEY, name TEXT NOT NULL UNIQUE, feel mood DEFAULT 'ok', tags TEXT[], meta JSONB,
            pic BYTEA, score NUMERIC(8,2) CHECK (score >= 0), seen TIMESTAMPTZ, ok BOOLEAN, shout TEXT GENERATED ALWAYS AS (name || '!') STORED);
        CREATE TABLE sales.deals (id INT GENERATED ALWAYS AS IDENTITY PRIMARY KEY, author_id INT REFERENCES authors (id), amount REAL);
        CREATE INDEX deals_amount ON sales.deals (amount DESC);
        CREATE VIEW b_view AS SELECT name FROM authors;
        CREATE VIEW a_view AS SELECT name FROM b_view;
        CREATE MATERIALIZED VIEW m_view AS SELECT count(*) AS n FROM sales.deals;
        INSERT INTO authors (name, feel, tags, meta, pic, score, seen, ok) VALUES
            ('O''Brien', 'happy', '{a,\"b c\"}', '{\"k\": [1, 2]}', '\\x00ff10', 12.50, '2024-02-29 10:00:00+00', true),
            ('back\\slash ✓', NULL, NULL, NULL, decode(repeat('00ab', 300), 'hex'), NULL, NULL, false);
        INSERT INTO sales.deals (author_id, amount) SELECT 1 + (n % 2), n / 4.0 FROM generate_series(1, 1500) n;
        REFRESH MATERIALIZED VIEW m_view;").await;

    let path = app.temp_root.with_file_name("pg.sql");
    let all = everything(&app, &id, "dmp_src").await;
    let views = app.sessions.get(&id).unwrap().driver.tables("dmp_src").await.unwrap().iter().filter(|t| t.kind == TableKind::View).count();
    assert_eq!(views, 3);
    let info = export_sql::dump(&app, &id, "dmp_src", &full(all), path.to_str().unwrap(), "d3", |_| {}).await.unwrap();
    assert_eq!(info.rows, 1502, "{info:?}");
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(text.find("CREATE VIEW \"b_view\"").unwrap() < text.find("CREATE VIEW \"a_view\"").unwrap(), "{text}");

    let dst = Some("dmp_dst");
    import_sql::run(&app, &id, dst, path.to_str().unwrap(), "i3", |_| {}).await.unwrap();
    same(&app, &id, src, dst, &[
        "SELECT id, name, feel::text, tags::text, meta::text, encode(pic, 'hex'), score::text, seen::text, ok::text, shout FROM authors ORDER BY id",
        "SELECT count(*), sum(amount)::text, max(id) FROM sales.deals",
        "SELECT * FROM a_view ORDER BY name",
        "SELECT n FROM m_view",
        "SELECT indexname, indexdef FROM pg_indexes WHERE schemaname IN ('public', 'sales') ORDER BY indexname",
        "SELECT conname, pg_get_constraintdef(oid) FROM pg_constraint WHERE connamespace IN (SELECT oid FROM pg_namespace WHERE nspname IN ('public','sales')) ORDER BY conname",
    ])
    .await;
    // counters carry on after the loaded rows
    exec(&app, &id, dst, "INSERT INTO authors (name) VALUES ('next'); INSERT INTO sales.deals (author_id, amount) VALUES (1, 1)").await;
    assert_eq!(rows(&app, &id, dst, "SELECT (SELECT max(id) FROM authors), (SELECT max(id) FROM sales.deals)").await[0], ["3", "1501"]);

    for db in ["dmp_src", "dmp_dst"] {
        app.sessions.get(&id).unwrap().driver.release_db(db).await;
        let _ = app.sessions.get(&id).unwrap().driver.run(None, &format!("DROP DATABASE {db} WITH (FORCE)"), 0).await;
    }
    connect::close_all(&app).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn sqlite_dump_loads_back() {
    let app = app("lite");
    let dir = app.temp_root.parent().unwrap().to_path_buf();
    let (a, b) = (dir.join("a.sqlite3"), dir.join("b.sqlite3"));
    rusqlite::Connection::open(&a)
        .unwrap()
        .execute_batch(
            "CREATE TABLE authors (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL UNIQUE, pic BLOB, score REAL, any_thing,
                 shout TEXT GENERATED ALWAYS AS (name || '!') VIRTUAL);
             CREATE TABLE log (n INTEGER);
             CREATE INDEX authors_score ON authors (score);
             CREATE TRIGGER authors_ai AFTER INSERT ON authors BEGIN INSERT INTO log VALUES (new.id); INSERT INTO log VALUES (-new.id); END;
             CREATE VIEW v AS SELECT name FROM authors;
             INSERT INTO authors (name, pic, score, any_thing) VALUES ('O''Brien', X'00FF10', 1.25, 'text'), ('two ✓', zeroblob(500), NULL, X'01'), ('three', NULL, -0.5, 42);",
        )
        .unwrap();
    rusqlite::Connection::open(&b).unwrap().execute_batch("CREATE TABLE keep (x)").unwrap();
    let ia = connect::open_file(&app, a.to_str().unwrap(), "o1", |_| {}).await.unwrap().id;
    let ib = connect::open_file(&app, b.to_str().unwrap(), "o2", |_| {}).await.unwrap().id;
    let path = dir.join("lite.sql");
    let all = everything(&app, &ia, "").await;
    export_sql::dump(&app, &ia, "", &full(all), path.to_str().unwrap(), "d4", |_| {}).await.unwrap();
    import_sql::run(&app, &ib, None, path.to_str().unwrap(), "i4", |_| {}).await.unwrap();
    for q in [
        "SELECT id, name, hex(pic), score, typeof(any_thing), quote(any_thing), shout FROM authors ORDER BY id",
        "SELECT * FROM log ORDER BY n",
        "SELECT * FROM v ORDER BY name",
        "SELECT type, name, sql FROM sqlite_master WHERE name NOT IN ('keep', 'sqlite_sequence') ORDER BY name",
    ] {
        assert_eq!(rows(&app, &ia, None, q).await, rows(&app, &ib, None, q).await, "{q}");
    }
    exec(&app, &ib, None, "INSERT INTO authors (name) VALUES ('four')").await;
    assert_eq!(rows(&app, &ib, None, "SELECT max(id) FROM authors").await[0][0], "4");
    connect::close_all(&app).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn cancel_leaves_no_file() {
    let app = app("cancel");
    let dir = app.temp_root.parent().unwrap().to_path_buf();
    let a = dir.join("c.sqlite3");
    rusqlite::Connection::open(&a)
        .unwrap()
        .execute_batch("CREATE TABLE t (n INTEGER, pad TEXT); WITH RECURSIVE s(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM s WHERE n < 300000) INSERT INTO t SELECT n, hex(randomblob(40)) FROM s;")
        .unwrap();
    let id = connect::open_file(&app, a.to_str().unwrap(), "o", |_| {}).await.unwrap().id;
    let path = dir.join("c.sql");
    let all = everything(&app, &id, "").await;
    let sessions = &app.sessions;
    let r = export_sql::dump(&app, &id, "", &full(all), path.to_str().unwrap(), "job", |p| {
        if p.rows > 0 {
            sessions.cancel_import("job");
        }
    })
    .await;
    assert!(r.is_err());
    assert!(!path.exists());
    connect::close_all(&app).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn table_and_result_as_inserts_keep_filters_and_sort() {
    use sql_sheet_lib::core::{ColumnFilter, FilterOp};
    use sql_sheet_lib::services::{query, Target, View};
    let app = app("view");
    let dir = app.temp_root.parent().unwrap().to_path_buf();
    let a = dir.join("v.sqlite3");
    rusqlite::Connection::open(&a)
        .unwrap()
        .execute_batch(
            "CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT, price NUMERIC, pic BLOB);
             INSERT INTO items VALUES (1, 'pen', 1.5, X'00FF'), (2, 'O''Brien book', 12, zeroblob(100)), (3, 'pad', 3, NULL), (4, 'bag', 30, NULL);",
        )
        .unwrap();
    let id = connect::open_file(&app, a.to_str().unwrap(), "o", |_| {}).await.unwrap().id;
    let view = View {
        sort: Some("price".into()),
        desc: true,
        column_filters: vec![ColumnFilter { column: "price".into(), op: FilterOp::Lt, value: "20".into(), value2: String::new() }],
        ..Default::default()
    };
    let target = Target::Table { source_id: id.clone(), table: TableRef { db: None, schema: None, name: "items".into() } };
    let path = dir.join("items.sql");
    let r = export_sql::export_inserts(&app, &id, &target, &view, path.to_str().unwrap(), "items").await.unwrap();
    assert_eq!(r.rows, 3);
    let text = std::fs::read_to_string(&path).unwrap();
    let book = text.find("'O''Brien book'").unwrap();
    assert!(book < text.find("'pad'").unwrap() && text.find("'pad'").unwrap() < text.find("'pen'").unwrap(), "sorted by price, high first:\n{text}");
    assert!(text.contains("INSERT INTO \"items\" (\"id\", \"name\", \"price\", \"pic\") VALUES") && text.contains("X'00FF'") && !text.contains("'bag'"));

    // load it into a fresh copy of the table: every byte comes back
    exec(&app, &id, None, "CREATE TABLE copy AS SELECT * FROM items WHERE 0").await;
    let sql = text.replace("INSERT INTO \"items\"", "INSERT INTO \"copy\"");
    exec(&app, &id, None, &sql).await;
    assert_eq!(
        rows(&app, &id, None, "SELECT id, hex(pic) FROM copy ORDER BY id").await,
        rows(&app, &id, None, "SELECT id, hex(pic) FROM items WHERE price < 20 ORDER BY id").await
    );

    // a query result goes into a table named after the tab
    let q = query::run(&app, &id, None, "SELECT name, price * 2 AS twice FROM items").await.unwrap();
    let result = Target::Result { result_id: q.result_id.unwrap() };
    let view = View { sort: Some("twice".into()), ..Default::default() };
    let r = export_sql::export_inserts(&app, &id, &result, &view, path.to_str().unwrap(), "query_result").await.unwrap();
    assert_eq!(r.rows, 4);
    let text = std::fs::read_to_string(&path).unwrap();
    assert!(text.contains("INSERT INTO \"query_result\" (\"name\", \"twice\") VALUES\n('pen', 3"), "{text}");
    connect::close_all(&app).await;
}

#[tokio::test(flavor = "multi_thread")]
async fn ticked_rows_only() {
    use sql_sheet_lib::services::{export, query, Pick, Target, View};
    let app = app("pick");
    let dir = app.temp_root.parent().unwrap().to_path_buf();
    let a = dir.join("p.sqlite3");
    rusqlite::Connection::open(&a)
        .unwrap()
        .execute_batch("CREATE TABLE n (id INTEGER PRIMARY KEY, label TEXT); WITH RECURSIVE s(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM s WHERE i < 50) INSERT INTO n SELECT i, 'row ' || i FROM s;")
        .unwrap();
    let id = connect::open_file(&app, a.to_str().unwrap(), "o", |_| {}).await.unwrap().id;
    // page 2 of 10 rows, sorted high first: rows 40..31; ticked the 1st and 4th → 40 and 37
    let view = View { sort: Some("id".into()), desc: true, pick: Some(Pick { offset: 10, limit: 10, rows: vec![0, 3] }), ..Default::default() };
    let table = Target::Table { source_id: id.clone(), table: TableRef { db: None, schema: None, name: "n".into() } };

    let sql = dir.join("pick.sql");
    let r = export_sql::export_inserts(&app, &id, &table, &view, sql.to_str().unwrap(), "n").await.unwrap();
    assert_eq!(r.rows, 2);
    assert!(std::fs::read_to_string(&sql).unwrap().ends_with("(40, 'row 40'),\n(37, 'row 37');\n"));

    let csv = dir.join("pick.csv");
    export::export_one(&app, &table, &view, csv.to_str().unwrap(), "n").await.unwrap();
    assert_eq!(std::fs::read_to_string(&csv).unwrap(), "\u{feff}id,label\r\n40,row 40\r\n37,row 37\r\n");

    let q = query::run(&app, &id, None, "SELECT label FROM n WHERE id <= 5").await.unwrap();
    let result = Target::Result { result_id: q.result_id.unwrap() };
    let view = View { pick: Some(Pick { offset: 0, limit: 100, rows: vec![1, 4] }), ..Default::default() };
    export::export_one(&app, &result, &view, csv.to_str().unwrap(), "r").await.unwrap();
    assert_eq!(std::fs::read_to_string(&csv).unwrap(), "\u{feff}label\r\nrow 2\r\nrow 5\r\n");
    connect::close_all(&app).await;
}
