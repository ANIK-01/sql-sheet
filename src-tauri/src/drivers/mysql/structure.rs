//! The structure tab for MySQL: information_schema, with comments.

use super::dialect::MySqlDialect;
use super::MySqlDriver;
use crate::core::{value, Dialect, Driver, ForeignKeyInfo, IndexInfo, StructureCaps, StructureColumn, TableOptions, TableRef, TableStructure};
use crate::error::AppResult;

pub async fn structure(drv: &MySqlDriver, t: &TableRef) -> AppResult<TableStructure> {
    let lit = |s: &str| MySqlDialect.inline_text(s).unwrap_or_default();
    let filter = format!("TABLE_SCHEMA = {} AND TABLE_NAME = {}", lit(t.db.as_deref().unwrap_or_default()), lit(&t.name));
    let text = |c: &crate::core::Cell| value::to_text(c);

    let extras = drv
        .fetch(None, &format!("SELECT COLUMN_NAME, COLUMN_COMMENT, EXTRA, COLUMN_DEFAULT, COLLATION_NAME FROM information_schema.COLUMNS WHERE {filter} ORDER BY ORDINAL_POSITION"), &[])
        .await?;
    let mariadb = drv.version().contains("MariaDB");
    let columns = drv
        .columns(t)
        .await?
        .into_iter()
        .map(|c| {
            let row = extras.rows.iter().find(|r| text(&r[0]) == c.name);
            let extra = row.map(|r| text(&r[2])).unwrap_or_default().replace("DEFAULT_GENERATED", "").trim().to_ascii_lowercase().replace('_', " ");
            let raw = row.and_then(|r| value::opt_text(&r[3]));
            let generated_default = row.is_some_and(|r| text(&r[2]).contains("DEFAULT_GENERATED"));
            StructureColumn {
                comment: row.map(|r| text(&r[1])).unwrap_or_default(),
                default_sql: default_sql(raw, mariadb, generated_default),
                collation: row.and_then(|r| value::opt_text(&r[4])).unwrap_or_default(),
                extra,
                column: c,
            }
        })
        .collect();

    let idx = drv
        .fetch(None, &format!("SELECT INDEX_NAME, NON_UNIQUE, COLUMN_NAME, COLLATION, INDEX_TYPE FROM information_schema.STATISTICS WHERE {filter} ORDER BY INDEX_NAME <> 'PRIMARY', INDEX_NAME, SEQ_IN_INDEX"), &[])
        .await?;
    let column = |r: &crate::core::Row| if text(&r[3]) == "D" { format!("{} DESC", text(&r[2])) } else { text(&r[2]) };
    let mut indexes = IndexInfo::group(idx.rows.iter().map(|r| (text(&r[0]), text(&r[1]) == "0", text(&r[0]) == "PRIMARY", column(r))));
    for i in &mut indexes {
        i.fulltext = idx.rows.iter().any(|r| text(&r[0]) == i.name && text(&r[4]) == "FULLTEXT");
    }

    let fk = drv
        .fetch(
            None,
            &format!(
                "SELECT CONSTRAINT_NAME, COLUMN_NAME, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME FROM information_schema.KEY_COLUMN_USAGE
                  WHERE {filter} AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY CONSTRAINT_NAME, ORDINAL_POSITION"
            ),
            &[],
        )
        .await?;
    let mut foreign_keys = ForeignKeyInfo::group(fk.rows.iter().map(|r| (text(&r[0]), text(&r[1]), text(&r[2]), text(&r[3]))));
    let rules = drv
        .fetch(
            None,
            &format!(
                "SELECT CONSTRAINT_NAME, DELETE_RULE, UPDATE_RULE FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = {} AND TABLE_NAME = {}",
                lit(t.db.as_deref().unwrap_or_default()),
                lit(&t.name)
            ),
            &[],
        )
        .await?;
    for f in &mut foreign_keys {
        if let Some(r) = rules.rows.iter().find(|r| text(&r[0]) == f.name) {
            (f.on_delete, f.on_update) = (text(&r[1]), text(&r[2]));
        }
    }

    let info = drv.fetch(None, &format!("SELECT TABLE_COMMENT, ENGINE, TABLE_COLLATION, AUTO_INCREMENT FROM information_schema.TABLES WHERE {filter}"), &[]).await?;
    let comment = info.rows.first().map(|r| text(&r[0])).unwrap_or_default();
    let list = |sql: &'static str| async move { drv.fetch(None, sql, &[]).await.map(|r| r.rows.iter().map(|x| text(&x[0])).collect::<Vec<_>>()).unwrap_or_default() };
    let options = TableOptions {
        engine: info.rows.first().map(|r| text(&r[1])).unwrap_or_default(),
        collation: info.rows.first().map(|r| text(&r[2])).unwrap_or_default(),
        auto_increment: info.rows.first().and_then(|r| text(&r[3]).parse().ok()),
        engines: list("SELECT ENGINE FROM information_schema.ENGINES WHERE SUPPORT IN ('YES', 'DEFAULT') ORDER BY ENGINE").await,
        collations: list("SELECT COLLATION_NAME FROM information_schema.COLLATIONS ORDER BY COLLATION_NAME").await,
    };
    Ok(TableStructure { columns, indexes, foreign_keys, comment, has_comments: true, caps: StructureCaps { primary_key: true, fulltext: true, foreign_keys: true, table_options: true, move_columns: true, auto: true }, options })
}

/// The default as SQL. MariaDB already gives SQL (quoted text, NULL as "NULL"); MySQL gives
/// the bare value, with expressions marked DEFAULT_GENERATED.
fn default_sql(raw: Option<String>, mariadb: bool, expression: bool) -> Option<String> {
    let raw = raw?;
    if mariadb {
        return (raw != "NULL").then_some(raw);
    }
    if expression {
        let upper = raw.to_ascii_uppercase();
        return Some(if upper.starts_with("CURRENT_TIMESTAMP") || upper.starts_with("NOW(") { raw } else { format!("({raw})") });
    }
    Some(if crate::core::query::is_number(&raw) { raw } else { MySqlDialect.readable_text(&raw) })
}

#[cfg(test)]
mod tests {
    use super::default_sql;

    #[test]
    fn defaults_as_sql() {
        assert_eq!(default_sql(Some("'new'".into()), true, false).as_deref(), Some("'new'"));
        assert_eq!(default_sql(Some("NULL".into()), true, false), None);
        assert_eq!(default_sql(Some("new".into()), false, false).as_deref(), Some("'new'"));
        assert_eq!(default_sql(Some("0.00".into()), false, false).as_deref(), Some("0.00"));
        assert_eq!(default_sql(Some("CURRENT_TIMESTAMP".into()), false, true).as_deref(), Some("CURRENT_TIMESTAMP"));
        assert_eq!(default_sql(Some("uuid()".into()), false, true).as_deref(), Some("(uuid())"));
        assert_eq!(default_sql(None, false, false), None);
    }
}
