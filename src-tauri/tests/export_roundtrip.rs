use sql_sheet_lib::core::{query, value, Driver, PageRequest, Row, TableRef};
use sql_sheet_lib::drivers::sqlite::SqliteDriver;
use sql_sheet_lib::error::AppResult;
use sql_sheet_lib::export::{self, RowStream, SheetSource};
use sql_sheet_lib::files::{self, FileKind};
use std::sync::atomic::AtomicBool;
use std::sync::Arc;

fn rows() -> Vec<Row> {
    vec![
        vec![value::int(1), value::text("Ana, \"A\""), value::float(12.5), value::boolean(true), value::null()],
        vec![value::int(2), value::text("multi\nline Zoë"), value::int(-7), value::boolean(false), value::text("00123")],
        vec![value::int(3), value::text("İstanbul"), value::float(0.25), value::null(), value::text("x")],
    ]
}
fn cols() -> Vec<String> {
    ["id", "name", "amount", "ok", "code"].iter().map(|s| s.to_string()).collect()
}

struct Mem(String, Vec<Row>);
impl SheetSource for Mem {
    fn name(&self) -> String { self.0.clone() }
    fn open(&mut self) -> AppResult<RowStream> {
        Ok(RowStream::from_batches(cols(), self.1.chunks(2).map(|c| c.to_vec()).collect()))
    }
}

async fn read_back(path: &std::path::Path, kind: FileKind) -> (SqliteDriver, Vec<(String, Vec<Row>)>) {
    let tmp = std::env::temp_dir().join(format!("sqlsheet-rt-{}", std::process::id()));
    let (copy, _, _) = files::import(path, kind, &tmp, &|_| {}, Arc::new(AtomicBool::new(false))).unwrap();
    let d = SqliteDriver::open(copy.to_str().unwrap(), false, true).await.unwrap();
    let mut out = vec![];
    for t in d.tables("main").await.unwrap() {
        let c = d.columns(&t.table).await.unwrap();
        let s = query::select_all(d.dialect(), &t.table, &c, &PageRequest::default());
        out.push((t.label.clone(), d.fetch(None, &s.sql, &s.params).await.unwrap().rows));
    }
    (d, out)
}

#[tokio::test(flavor = "multi_thread")]
async fn csv_and_xlsx_roundtrip() {
    let dir = std::env::temp_dir().join(format!("sqlsheet-exp-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();

    let csv = dir.join("out.csv");
    let n = tokio::task::spawn_blocking({
        let csv = csv.clone();
        move || export::write_csv(&csv, RowStream::from_batches(cols(), vec![rows()]))
    }).await.unwrap().unwrap();
    assert_eq!(n, 3);
    assert!(std::fs::read(&csv).unwrap().starts_with(&[0xEF, 0xBB, 0xBF]), "BOM for Excel");
    let (d, back) = read_back(&csv, FileKind::Csv).await;
    let expect: Vec<Row> = rows().into_iter().map(|r| r.into_iter().map(|c| match c {
        serde_json::Value::Bool(b) => value::text(b.to_string()),
        other => other,
    }).collect()).collect();
    assert_eq!(back[0].1, expect);
    d.close().await;

    // two sheets with the same name, the first split at 2 rows per sheet
    let xlsx = dir.join("out.xlsx");
    let n = tokio::task::spawn_blocking({
        let xlsx = xlsx.clone();
        move || export::write_xlsx(&xlsx, vec![Box::new(Mem("users".into(), rows())), Box::new(Mem("users".into(), rows()[..1].to_vec()))], 2)
    }).await.unwrap().unwrap();
    assert_eq!(n, 4);
    let (d, back) = read_back(&xlsx, FileKind::Xlsx).await;
    let names: Vec<_> = back.iter().map(|t| t.0.clone()).collect();
    assert_eq!(names, vec!["users", "users (2)", "users 2"]);
    let users = &back.iter().find(|t| t.0 == "users").unwrap().1;
    assert_eq!(users.len(), 2);
    // SQLite has no true/false type, so TRUE comes back as 1
    assert_eq!(users[0], vec![value::int(1), value::text("Ana, \"A\""), value::float(12.5), value::int(1), value::null()]);
    assert_eq!(users[1][1], value::text("multi\nline Zoë"));
    assert_eq!(users[1][4], value::text("00123"), "codes stay text");
    assert_eq!(back.iter().find(|t| t.0 == "users 2").unwrap().1[0][1], value::text("İstanbul"));
    d.close().await;

    assert_eq!(export::to_tsv(&cols()[..2], &rows()[..1].iter().map(|r| r[..2].to_vec()).collect::<Vec<_>>()), "id\tname\n1\tAna, \"A\"");
    assert_eq!(export::safe_file_name("sales/2026: Q1?"), "sales_2026_ Q1");
    let _ = TableRef { db: None, schema: None, name: String::new() };
    let _ = std::fs::remove_dir_all(&dir);
}
