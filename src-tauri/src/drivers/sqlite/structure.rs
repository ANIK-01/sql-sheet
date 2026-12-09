//! The structure tab for SQLite: pragmas. SQLite keeps no comments.

use super::dialect::SqliteDialect;
use super::SqliteDriver;
use crate::core::{value, Dialect, Driver, ForeignKeyInfo, IndexInfo, StructureColumn, TableRef, TableStructure};
use crate::error::AppResult;

pub async fn structure(drv: &SqliteDriver, t: &TableRef) -> AppResult<TableStructure> {
    let text = |c: &crate::core::Cell| value::to_text(c);
    let name = SqliteDialect.readable_text(&t.name);
    let cols = drv.columns(t).await?;

    let list = drv.fetch(None, &format!("SELECT name, \"unique\", origin FROM pragma_index_list({name}) ORDER BY origin <> 'pk', name"), &[]).await?;
    let mut indexes = Vec::new();
    for r in &list.rows {
        let idx = text(&r[0]);
        let info = drv.fetch(None, &format!("SELECT name, \"desc\" FROM pragma_index_xinfo({}) WHERE key = 1 ORDER BY seqno", SqliteDialect.readable_text(&idx)), &[]).await?;
        let columns = info.rows.iter().map(|c| if text(&c[1]) == "1" { format!("{} DESC", text(&c[0])) } else { text(&c[0]) }).collect();
        indexes.push(IndexInfo { columns, unique: text(&r[1]) == "1", primary: text(&r[2]) == "pk", name: idx, ..Default::default() });
    }
    // INTEGER PRIMARY KEY is the rowid itself: it has no index of its own
    if !indexes.iter().any(|i| i.primary) && cols.iter().any(|c| c.primary) {
        indexes.insert(0, IndexInfo { name: "PRIMARY KEY".into(), columns: cols.iter().filter(|c| c.primary).map(|c| c.name.clone()).collect(), unique: true, primary: true, ..Default::default() });
    }

    let fk = drv.fetch(None, &format!("SELECT id, \"from\", \"table\", \"to\", on_delete, on_update FROM pragma_foreign_key_list({name}) ORDER BY id, seq"), &[]).await?;
    let mut foreign_keys = ForeignKeyInfo::group(fk.rows.iter().map(|r| (format!("fk {}", text(&r[0])), text(&r[1]), text(&r[2]), value::opt_text(&r[3]).unwrap_or_default())));
    for f in &mut foreign_keys {
        if let Some(r) = fk.rows.iter().find(|r| format!("fk {}", text(&r[0])) == f.name) {
            (f.on_delete, f.on_update) = (text(&r[4]), text(&r[5]));
        }
    }

    let columns = cols.into_iter().map(|c| StructureColumn { extra: if c.auto { "auto".into() } else { String::new() }, comment: String::new(), default_sql: c.default.clone(), collation: String::new(), column: c }).collect();
    Ok(TableStructure { columns, indexes, foreign_keys, comment: String::new(), has_comments: false, caps: Default::default(), options: Default::default() })
}
