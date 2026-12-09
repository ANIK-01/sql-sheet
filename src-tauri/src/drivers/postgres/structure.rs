//! The structure tab for Postgres: the catalog, with comments.

use super::dump::regclass;
use super::PgDriver;
use crate::core::{value, Driver, ForeignKeyInfo, IndexInfo, StructureCaps, StructureColumn, TableRef, TableStructure};
use crate::error::AppResult;

/// Separates names inside one text value (a character no name uses).
const SEP: char = '\u{1f}';

pub async fn structure(drv: &PgDriver, t: &TableRef) -> AppResult<TableStructure> {
    let db = t.db.as_deref();
    let reg = regclass(t);
    let text = |c: &crate::core::Cell| value::to_text(c);

    let extras = drv
        .fetch(
            db,
            &format!(
                "SELECT attname, COALESCE(col_description(attrelid, attnum), ''), attidentity::text, attgenerated::text
                   FROM pg_attribute WHERE attrelid = {reg} AND attnum > 0 AND NOT attisdropped"
            ),
            &[],
        )
        .await?;
    let columns = drv
        .columns(t)
        .await?
        .into_iter()
        .map(|c| {
            let row = extras.rows.iter().find(|r| text(&r[0]) == c.name);
            let extra = match row.map(|r| (text(&r[2]), text(&r[3]))) {
                Some((i, _)) if i == "a" => "identity always".into(),
                Some((i, _)) if i == "d" => "identity".into(),
                Some((_, g)) if g == "s" => "generated".into(),
                _ if c.default.as_deref().is_some_and(|d| d.starts_with("nextval(")) => "serial".into(),
                _ => String::new(),
            };
            StructureColumn { comment: row.map(|r| text(&r[1])).unwrap_or_default(), extra, default_sql: c.default.clone(), collation: String::new(), column: c }
        })
        .collect();

    let idx = drv
        .fetch(
            db,
            &format!(
                "SELECT i.relname, ix.indisunique, ix.indisprimary,
                        EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = ix.indexrelid AND c.conrelid = ix.indrelid AND c.contype IN ('p','u','x')),
                        array_to_string(ARRAY(SELECT pg_get_indexdef(ix.indexrelid, k, true) || CASE WHEN (ix.indoption[k - 1] & 1) = 1 THEN ' DESC' ELSE '' END FROM generate_series(1, ix.indnkeyatts) k), chr(31))
                   FROM pg_index ix JOIN pg_class i ON i.oid = ix.indexrelid
                  WHERE ix.indrelid = {reg} ORDER BY NOT ix.indisprimary, i.relname"
            ),
            &[],
        )
        .await?;
    let indexes = idx
        .rows
        .iter()
        .map(|r| IndexInfo {
            name: text(&r[0]),
            unique: value::truthy(&r[1]),
            primary: value::truthy(&r[2]),
            constraint: value::truthy(&r[3]),
            columns: text(&r[4]).split(SEP).map(|c| c.trim_matches('"').replace("\" DESC", " DESC")).collect(),
            fulltext: false,
        })
        .collect();

    let names = |keys: &str, rel: &str| {
        format!("array_to_string(ARRAY(SELECT a.attname FROM unnest(c.{keys}) WITH ORDINALITY k(n, o) JOIN pg_attribute a ON a.attrelid = c.{rel} AND a.attnum = k.n ORDER BY k.o), chr(31))")
    };
    let fk = drv
        .fetch(
            db,
            &format!(
                "SELECT c.conname, {}, cf.relname, nf.nspname, {}, c.confdeltype::text, c.confupdtype::text
                   FROM pg_constraint c JOIN pg_class cf ON cf.oid = c.confrelid JOIN pg_namespace nf ON nf.oid = cf.relnamespace
                  WHERE c.conrelid = {reg} AND c.contype = 'f' ORDER BY c.conname",
                names("conkey", "conrelid"),
                names("confkey", "confrelid")
            ),
            &[],
        )
        .await?;
    let foreign_keys = fk
        .rows
        .iter()
        .map(|r| ForeignKeyInfo {
            name: text(&r[0]),
            columns: text(&r[1]).split(SEP).map(String::from).collect(),
            ref_table: text(&r[2]),
            ref_schema: text(&r[3]),
            ref_columns: text(&r[4]).split(SEP).map(String::from).collect(),
            on_delete: action(&text(&r[5])),
            on_update: action(&text(&r[6])),
        })
        .collect();

    let comment = drv.fetch(db, &format!("SELECT COALESCE(obj_description({reg}, 'pg_class'), '')"), &[]).await?;
    let comment = comment.rows.first().map(|r| text(&r[0])).unwrap_or_default();
    Ok(TableStructure { columns, indexes, foreign_keys, comment, has_comments: true, caps: StructureCaps { primary_key: true, fulltext: false, foreign_keys: true, table_options: false, move_columns: false, auto: true }, options: Default::default() })
}

/// pg_constraint's one-letter action as SQL.
fn action(code: &str) -> String {
    match code {
        "c" => "CASCADE",
        "r" => "RESTRICT",
        "n" => "SET NULL",
        "d" => "SET DEFAULT",
        _ => "NO ACTION",
    }
    .into()
}
