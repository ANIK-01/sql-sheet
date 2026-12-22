use sql_sheet_lib::core::{value, Driver, PageRequest, TableRef};
use sql_sheet_lib::drivers::sqlite::SqliteDriver;
use sql_sheet_lib::files::dump::{parse_all, DumpDialect, DumpReader, DumpSink};
use sql_sheet_lib::files::{self, FileKind};
use sql_sheet_lib::core::{query, Row};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

fn fixture(name: &str) -> Vec<u8> {
    std::fs::read(format!("{}/tests/fixtures/{name}", env!("CARGO_MANIFEST_DIR"))).unwrap()
}

fn table<'a>(t: &'a [(String, Vec<String>, Vec<Row>)], name: &str) -> &'a (String, Vec<String>, Vec<Row>) {
    t.iter().find(|x| x.0 == name).unwrap_or_else(|| panic!("no table {name}"))
}

#[test]
fn mysql_dump() {
    let (d, t) = parse_all(&fixture("fixtures_mysql.sql"));
    assert_eq!(d, DumpDialect::MySql);
    let u = table(&t, "users");
    assert_eq!(u.1, vec!["id", "name", "price", "bio"]);
    assert_eq!(u.2.len(), 3);
    assert_eq!(u.2[0], vec![value::int(1), value::text("O'Brien"), value::float(12.5), value::text("line1\nline2; with semicolon")]);
    assert_eq!(u.2[1], vec![value::int(2), value::text("Ana (Souza)"), value::null(), value::text("back\\slash")]);
    assert_eq!(u.2[2][1], value::text("Li, Wei"));
    let o = table(&t, "orders");
    assert_eq!(o.1, vec!["id", "user_id", "note"]);
    assert_eq!(o.2[1][2], value::text("it's ok"));
}

#[test]
fn postgres_dump() {
    let (d, t) = parse_all(&fixture("fixtures_pg.sql"));
    assert_eq!(d, DumpDialect::Postgres);
    let it = table(&t, "items");
    assert_eq!(it.1, vec!["id", "title", "tags", "created"]);
    assert_eq!(it.2.len(), 2);
    assert_eq!(it.2[1][1], value::text("Tab\there"));
    assert_eq!(it.2[1][2], value::null());
    let n = table(&t, "notes");
    assert_eq!(n.2, vec![vec![value::int(1), value::text("x")], vec![value::int(2), value::text("it's")]]);
}

#[test]
fn sqlite_dump() {
    let (d, t) = parse_all(&fixture("fixtures_sqlite.sql"));
    assert_eq!(d, DumpDialect::Sqlite);
    let p = table(&t, "pets");
    assert_eq!(p.1, vec!["id", "name", "path"]);
    assert_eq!(p.2, vec![vec![value::int(1), value::text("Rex"), value::text("C:\\dir\\")], vec![value::int(2), value::text("Mia's cat"), value::null()]]);
}

#[derive(Default)]
struct Rows(Vec<(String, Vec<Row>)>);
impl DumpSink for Rows {
    fn table(&mut self, _: &str, _: Vec<String>, _: Vec<String>) -> sql_sheet_lib::error::AppResult<()> { Ok(()) }
    fn rows(&mut self, name: &str, _: Option<Vec<String>>, rows: Vec<Row>) -> sql_sheet_lib::error::AppResult<()> {
        self.0.push((name.into(), rows));
        Ok(())
    }
}

#[test]
fn same_result_in_tiny_pieces() {
    for f in ["fixtures_mysql.sql", "fixtures_pg.sql", "fixtures_sqlite.sql"] {
        let text = fixture(f);
        let (dialect, whole) = parse_all(&text);
        for size in [1, 2, 3, 7, 13, 64, 65, 100] {
            let mut got = Rows::default();
            {
                let mut r = DumpReader::new(&mut got, Some(dialect));
                for ch in text.chunks(size) {
                    r.push(ch).unwrap();
                }
                r.finish().unwrap();
            }
            for (name, _, rows) in &whole {
                let mine: Vec<Row> = got.0.iter().filter(|x| &x.0 == name).flat_map(|x| x.1.clone()).collect();
                let strip = |v: &Vec<Row>| v.iter().map(|r| r.iter().filter(|c| !c.is_null()).cloned().collect::<Vec<_>>()).collect::<Vec<_>>();
                assert_eq!(strip(&mine), strip(rows), "{f} chunk {size} table {name}");
            }
        }
    }
}

async fn open_copy(path: &std::path::Path, kind: FileKind) -> (SqliteDriver, String) {
    let tmp = std::env::temp_dir().join(format!("sqlsheet-it-{}", std::process::id()));
    let cancel = Arc::new(AtomicBool::new(false));
    let (copy, _version, note) = files::import(path, kind, &tmp, &|_| {}, cancel).unwrap();
    (SqliteDriver::open(copy.to_str().unwrap(), false, true).await.unwrap(), note)
}

#[tokio::test]
async fn dump_into_temporary_sqlite_then_query() {
    let path = std::path::PathBuf::from(format!("{}/tests/fixtures/fixtures_mysql.sql", env!("CARGO_MANIFEST_DIR")));
    assert_eq!(files::detect(&path).unwrap(), FileKind::Sql);
    let (d, note) = open_copy(&path, FileKind::Sql).await;
    assert!(note.starts_with("2 table(s), 5 row(s)"), "{note}");
    let t = d.tables("main").await.unwrap();
    assert_eq!(t.iter().map(|x| (x.label.as_str(), x.rows)).collect::<Vec<_>>(), vec![("orders", Some(2)), ("users", Some(3))]);
    let users = TableRef { db: None, schema: None, name: "users".into() };
    let cols = d.columns(&users).await.unwrap();
    assert_eq!(cols[0].type_name, "int(11)", "original type kept");
    assert_eq!(d.known_count(&users).await, Some(3));
    let s = query::select_page(d.dialect(), &users, &cols, &PageRequest { limit: 5, sort: Some("id".into()), desc: true, ..Default::default() });
    assert_eq!(d.fetch(None, &s.sql, &s.params).await.unwrap().rows[0][0], value::int(3));
    let copy = d.path().to_path_buf();
    d.close().await;
    assert!(!copy.exists(), "copy deleted on close");
}

#[tokio::test]
async fn csv_tricky_content() {
    let dir = std::env::temp_dir().join(format!("sqlsheet-csv-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let f = dir.join("people.csv");
    std::fs::write(&f, "\u{feff}id;name;note;code\r\n1;\"Ana; \"\"A\"\"\";\"multi\r\nline\";00123\r\n2;Tom;;\r\n\r\n3;Zoë;x;7\r\n").unwrap();
    let (d, note) = open_copy(&f, FileKind::Csv).await;
    assert_eq!(note, "3 row(s) read");
    let t = TableRef { db: None, schema: None, name: "people".into() };
    let cols = d.columns(&t).await.unwrap();
    assert_eq!(cols.iter().map(|c| c.name.as_str()).collect::<Vec<_>>(), vec!["id", "name", "note", "code"]);
    let s = query::select_page(d.dialect(), &t, &cols, &PageRequest { limit: 10, ..Default::default() });
    let rows = d.fetch(None, &s.sql, &s.params).await.unwrap().rows;
    assert_eq!(rows[0], vec![value::int(1), value::text("Ana; \"A\""), value::text("multi\r\nline"), value::text("00123")]);
    assert_eq!(rows[1], vec![value::int(2), value::text("Tom"), value::null(), value::null()]);
    assert_eq!(rows[2][1], value::text("Zoë"));
    d.close().await;
}

#[test]
fn cancel_stops_and_cleans_up() {
    let path = std::path::PathBuf::from(format!("{}/tests/fixtures/fixtures_pg.sql", env!("CARGO_MANIFEST_DIR")));
    let tmp = std::env::temp_dir().join(format!("sqlsheet-cancel-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&tmp);
    let e = files::import(&path, FileKind::Sql, &tmp, &|_| {}, Arc::new(AtomicBool::new(true))).err().unwrap();
    assert_eq!(e.to_string(), "Canceled.");
    // The copy goes to the temp folder, or beside the file when that drive is short of space
    // (then a note in the temp folder lists the other folder, which is not a copy).
    let beside = path.parent().unwrap().join(files::temp::BESIDE_DIR);
    let copies: Vec<String> = [tmp, beside]
        .iter()
        .filter_map(|dir| std::fs::read_dir(dir).ok())
        .flatten()
        .filter_map(|f| f.ok())
        .map(|f| f.file_name().to_string_lossy().into_owned())
        .filter(|n| n.starts_with(&format!("{}-", std::process::id())) && n.contains(".sqlite"))
        .collect();
    assert!(copies.is_empty(), "no copy left behind: {copies:?}");
}

/// cargo test --release --test files_import big_dump -- --ignored --nocapture
/// with SQLSHEET_TEST_DUMP=/path/to/file.sql
#[tokio::test]
#[ignore]
async fn big_dump() {
    let Ok(p) = std::env::var("SQLSHEET_TEST_DUMP") else { return };
    for path in p.split(',') {
        let path = std::path::PathBuf::from(path);
        let t0 = std::time::Instant::now();
        let ticks = std::sync::atomic::AtomicU64::new(0);
        let tmp = std::env::temp_dir().join("sqlsheet-big");
        let (copy, version, note) = files::import(&path, FileKind::Sql, &tmp, &|p| {
            if ticks.fetch_add(1, std::sync::atomic::Ordering::Relaxed) % 50 == 0 {
                eprintln!("  {:.2}/{:.2} GB {} rows {:.0}s", p.bytes as f64 / 1e9, p.total as f64 / 1e9, p.rows, t0.elapsed().as_secs_f64());
            }
        }, Arc::new(AtomicBool::new(false))).unwrap();
        let secs = t0.elapsed().as_secs_f64();
        let d = SqliteDriver::open(copy.to_str().unwrap(), false, true).await.unwrap();
        let tables = d.tables("main").await.unwrap();
        let big = tables.iter().max_by_key(|t| t.rows.unwrap_or(0)).unwrap().clone();
        let cols = d.columns(&big.table).await.unwrap();
        let total = big.rows.unwrap();
        let t1 = std::time::Instant::now();
        let last = d.seek_page(&big.table, total.saturating_sub(100), 100, total).await.unwrap().map(|r| r.rows.len());
        let seek_ms = t1.elapsed().as_millis();
        let t2 = std::time::Instant::now();
        let c = query::count(d.dialect(), &big.table, &cols, &PageRequest { filter: "İstanbul".into(), ..Default::default() });
        let hits = d.fetch(None, &c.sql, &c.params).await.unwrap().rows[0][0].clone();
        let filter_ms = t2.elapsed().as_millis();
        let rss = std::fs::read_to_string("/proc/self/status").unwrap_or_default().lines().find(|l| l.starts_with("VmHWM")).unwrap_or("").to_string();
        eprintln!("{} | {version} | {note} | {secs:.1}s | copy {:.2} GB | last page {last:?} in {seek_ms} ms | filter 'İstanbul' {hits} hits in {filter_ms} ms | peak {rss}",
            path.file_name().unwrap().to_string_lossy(), std::fs::metadata(&copy).unwrap().len() as f64 / 1e9);
        eprintln!("  tables: {}", tables.iter().map(|t| format!("{}={}", t.label, t.rows.unwrap_or(0))).collect::<Vec<_>>().join(", "));
        d.close().await;
    }
}
