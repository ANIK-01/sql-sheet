use sql_sheet_lib::core::{value, PageRequest, TableRef};
use sql_sheet_lib::drivers::ConnectConfig;
use sql_sheet_lib::net::SshConfig;
use sql_sheet_lib::services::{browse, connect, export, query, App, Target, View};
use sql_sheet_lib::store::Store;

fn app(tag: &str) -> App {
    let dir = std::env::temp_dir().join(format!("sqlsheet-e2e-{tag}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    App { sessions: Default::default(), store: Store::open(&dir.join("data")), temp_root: dir.join("temp") }
}

#[tokio::test(flavor = "multi_thread")]
async fn file_browse_query_export() {
    let app = app("file");
    let path = format!("{}/tests/fixtures/fixtures_mysql.sql", env!("CARGO_MANIFEST_DIR"));
    let info = connect::open_file(&app, &path, "i1", |_| {}).await.unwrap();
    assert_eq!(info.version, ".sql file · MySQL dump");
    assert!(info.flat && info.temporary_copy);
    assert_eq!(app.store.recent_files()[0].path, path);

    let tables = browse::tables(&app, &info.id, "main").await.unwrap();
    let users = tables.iter().find(|t| t.label == "users").unwrap().table.clone();
    let target = Target::Table { source_id: info.id.clone(), table: users.clone() };
    let p = browse::page(&app, &target, &PageRequest { limit: 2, sort: Some("id".into()), desc: true, ..Default::default() }).await.unwrap();
    assert_eq!((p.total, p.rows.len(), p.types[0].as_str()), (3, 2, "int(11)"));
    let p = browse::page(&app, &target, &PageRequest { limit: 10, filter: "brien".into(), ..Default::default() }).await.unwrap();
    assert_eq!(p.total, 1);

    let q = query::run(&app, &info.id, None, "SELECT u.name, o.note FROM users u JOIN orders o ON o.user_id = u.id ORDER BY o.id;").await.unwrap();
    assert!(q.note.contains("temporary copy"));
    let rt = Target::Result { result_id: q.result_id.clone().unwrap() };
    let rp = browse::page(&app, &rt, &PageRequest { limit: 10, sort: Some("name".into()), ..Default::default() }).await.unwrap();
    assert_eq!(rp.rows[0], vec![value::text("Ana (Souza)"), value::text("it's ok")]);
    let ch = query::run(&app, &info.id, None, "DELETE FROM users WHERE id = 3").await.unwrap();
    assert_eq!(ch.message, "1 row(s) affected");
    assert_eq!(browse::page(&app, &target, &PageRequest { limit: 10, ..Default::default() }).await.unwrap().total, 2, "counts refreshed after a change");

    let out = app.temp_root.parent().unwrap().join("out");
    std::fs::create_dir_all(&out).unwrap();
    let csv = out.join("users.csv");
    let r = export::export_one(&app, &target, &View { sort: Some("id".into()), desc: true, ..Default::default() }, csv.to_str().unwrap(), "users").await.unwrap();
    assert_eq!(r.rows, 2);
    let text = std::fs::read_to_string(&csv).unwrap();
    assert!(text.starts_with("\u{feff}id,name,price,bio\r\n2,Ana (Souza),,back\\slash"), "{text}");
    let x = out.join("result.xlsx");
    assert_eq!(export::export_one(&app, &rt, &View::default(), x.to_str().unwrap(), "result").await.unwrap().rows, 2);
    let all = out.join("all.xlsx");
    let r = export::export_database(&app, &info.id, "main", all.to_str().unwrap()).await.unwrap();
    assert_eq!((r.tables, r.rows), (2, 4));
    let folder = out.join("csvs");
    export::export_database(&app, &info.id, "main", folder.to_str().unwrap()).await.unwrap();
    assert!(folder.join("orders.csv").is_file() && folder.join("users.csv").is_file());
    let tsv = export::copy_page(&app, &target, &PageRequest { limit: 1, ..Default::default() }).await.unwrap();
    assert!(tsv.starts_with("id\tname\tprice\tbio\n1\tO'Brien"));

    assert_eq!(copies(&app, &path).len(), 1);
    connect::close_all(&app).await;
    let left = copies(&app, &path);
    assert!(left.is_empty(), "temporary copy deleted on exit: {left:?}");
}

/// This process's temporary copies: in the temp folder, or beside the file when that drive is
/// short of space (then the temp folder also holds a note naming that folder, not a copy).
fn copies(app: &App, file: &str) -> Vec<String> {
    let beside = std::path::Path::new(file).parent().unwrap().join(sql_sheet_lib::files::temp::BESIDE_DIR);
    [app.temp_root.clone(), beside]
        .iter()
        .filter_map(|dir| std::fs::read_dir(dir).ok())
        .flatten()
        .filter_map(|f| f.ok())
        .map(|f| f.file_name().to_string_lossy().into_owned())
        .filter(|n| n.starts_with(&format!("{}-", std::process::id())) && n.contains(".sqlite"))
        .collect()
}

#[tokio::test(flavor = "multi_thread")]
async fn saved_server_through_ssh() {
    let (Ok(my), Ok(ssh)) = (std::env::var("SQLSHEET_TEST_MYSQL"), std::env::var("SQLSHEET_TEST_SSH")) else { return };
    let m: Vec<&str> = my.splitn(4, ':').collect();
    let s: Vec<&str> = ssh.split(':').collect();
    let app = app("ssh");
    let cfg = ConnectConfig {
        name: "Remote via SSH".into(),
        driver: "mysql".into(),
        host: m[0].into(),
        port: m[1].parse().unwrap(),
        user: m[2].into(),
        password: m[3].into(),
        ssh: SshConfig { enabled: true, host: s[0].into(), port: s[1].parse().unwrap(), user: s[2].into(), auth: "password".into(), password: s[3].into(), ..Default::default() },
        ..Default::default()
    };
    let id = app.store.save_connection(cfg, false).unwrap();
    let saved = app.store.connection(&id).unwrap();
    assert!(connect::test(&app, &saved).await.unwrap().contains("MariaDB"));
    assert!(app.store.known_host(&format!("{}:{}", s[0], s[1])).is_some(), "server key remembered");
    let info = connect::open_server(&app, saved).await.unwrap();
    assert!(info.via_ssh);
    let dbs = browse::databases(&app, &info.id).await.unwrap();
    assert!(dbs.contains(&"shop".to_string()));
    let t = TableRef { db: Some("shop".into()), schema: None, name: "orders".into() };
    let p = browse::page(&app, &Target::Table { source_id: info.id.clone(), table: t }, &PageRequest { limit: 3, ..Default::default() }).await.unwrap();
    assert_eq!(p.rows.len(), 3);
    connect::close_all(&app).await;
}
