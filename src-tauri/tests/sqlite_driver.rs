use sql_sheet_lib::core::{query, value, Driver, PageRequest, QueryOutcome, TableRef};
use sql_sheet_lib::drivers::sqlite::SqliteDriver;

fn make_db(path: &std::path::Path, n: i64) {
    let c = rusqlite::Connection::open(path).unwrap();
    c.execute_batch("CREATE TABLE people (id INTEGER PRIMARY KEY, name TEXT, city TEXT, big INTEGER);").unwrap();
    let tx = c.unchecked_transaction().unwrap();
    {
        let mut st = tx.prepare("INSERT INTO people (name, city, big) VALUES (?1, ?2, ?3)").unwrap();
        for i in 1..=n {
            st.execute(rusqlite::params![format!("P{i}"), if i % 3 == 0 { "Berlin" } else { "Lisbon" }, 9_007_199_254_740_993i64]).unwrap();
        }
    }
    tx.commit().unwrap();
}

#[tokio::test]
async fn browse_query_stream() {
    let dir = std::env::temp_dir().join(format!("sqlsheet-test-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let file = dir.join("people.sqlite3");
    let _ = std::fs::remove_file(&file);
    make_db(&file, 12000);

    let d = SqliteDriver::open(file.to_str().unwrap(), false, false).await.unwrap();
    assert!(d.version().starts_with("SQLite 3"));
    let tables = d.tables("main").await.unwrap();
    assert_eq!(tables.len(), 1);
    assert_eq!(tables[0].rows, Some(12000));

    let t = TableRef { db: None, schema: None, name: "people".into() };
    let cols = d.columns(&t).await.unwrap();
    let req = PageRequest { offset: 0, limit: 2, sort: Some("id".into()), desc: true, filter: "berlin".into(), ..Default::default() };
    let s = query::select_page(d.dialect(), &t, &cols, &req);
    let rows = d.fetch(None, &s.sql, &s.params).await.unwrap();
    assert_eq!(rows.rows.iter().map(|r| r[0].clone()).collect::<Vec<_>>(), vec![value::int(12000), value::int(11997)]);
    assert_eq!(rows.rows[0][3], value::text("9007199254740993"));
    let c = query::count(d.dialect(), &t, &cols, &req);
    assert_eq!(d.fetch(None, &c.sql, &c.params).await.unwrap().rows[0][0], value::int(4000));

    let deep = d.seek_page(&t, 11000, 3, 12000).await.unwrap().expect("rowid seek");
    assert_eq!(deep.rows.iter().map(|r| r[0].clone()).collect::<Vec<_>>(), vec![value::int(11001), value::int(11002), value::int(11003)]);

    match d.run(None, "SELECT * FROM people", 100).await.unwrap() {
        QueryOutcome::Rows { rows, truncated, .. } => assert!(rows.len() == 100 && truncated),
        _ => panic!("expected rows"),
    }
    match d.run(None, "DELETE FROM people WHERE city = 'Berlin'", 100).await.unwrap() {
        QueryOutcome::Changed { affected, .. } => assert_eq!(affected, 4000),
        _ => panic!("expected change"),
    }

    let (tx, mut rx) = tokio::sync::mpsc::channel(4);
    let s = query::select_all(d.dialect(), &t, &cols, &PageRequest::default());
    let columns = d.stream(None, &s.sql, &s.params, tx).await.unwrap();
    assert_eq!(columns, vec!["id", "name", "city", "big"]);
    let mut n = 0;
    while let Some(b) = rx.recv().await {
        n += b.len();
    }
    assert_eq!(n, 8000);
    d.close().await;
    let _ = std::fs::remove_dir_all(&dir);
}
