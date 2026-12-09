//! Checks shared by the ALTER builders of each database.

use super::{AlterOp, ColumnSpec, Dialect, IndexInfo, StructureColumn, TableStructure};

pub type Check<T> = Result<T, String>;

/// The column an edit refers to, as it is now.
pub fn current<'a>(t: &'a TableStructure, name: &str) -> Check<&'a StructureColumn> {
    t.columns.iter().find(|c| c.column.name == name).ok_or_else(|| format!("No column named {name}. Refresh and try again."))
}

/// A name and a type are needed; the default, when set, can't be blank.
pub fn valid(s: &ColumnSpec) -> Check<()> {
    if s.name.trim().is_empty() {
        return Err("Enter a column name.".into());
    }
    if s.name != s.name.trim() {
        return Err(format!("The column name {:?} starts or ends with a space.", s.name));
    }
    if s.type_name.trim().is_empty() {
        return Err(format!("Enter a type for {}.", s.name));
    }
    if s.default_sql.as_deref().is_some_and(|d| d.trim().is_empty()) {
        return Err(format!("The default of {} is empty: clear it for no default, or write it as SQL ('' for empty text).", s.name));
    }
    Ok(())
}

/// Every edit checked; names must stay unique once all edits are made.
pub fn check_all(t: &TableStructure, ops: &[AlterOp]) -> Check<()> {
    if ops.is_empty() {
        return Err("Nothing to change.".into());
    }
    let mut names: Vec<String> = t.columns.iter().map(|c| c.column.name.to_lowercase()).collect();
    for op in ops {
        match op {
            AlterOp::Change { column, to } => {
                valid(to)?;
                current(t, column)?;
                names.retain(|n| *n != column.to_lowercase());
                names.push(to.name.to_lowercase());
            }
            AlterOp::Add { to } => {
                valid(to)?;
                names.push(to.name.to_lowercase());
            }
            AlterOp::Drop { column } => {
                current(t, column)?;
                names.retain(|n| *n != column.to_lowercase());
            }
            AlterOp::AddIndex { name, index_type: kind, columns } => {
                if columns.is_empty() {
                    return Err("Pick at least one column for the index.".into());
                }
                if kind != "primary" && name.trim().is_empty() {
                    return Err("Enter a name for the index.".into());
                }
                if !["index", "unique", "fulltext", "primary"].contains(&kind.as_str()) {
                    return Err(format!("Unknown index kind {kind}."));
                }
            }
            AlterOp::DropIndex { name } => {
                index(t, name)?;
            }
            AlterOp::TableComment { .. } => {}
        }
    }
    let mut sorted = names.clone();
    sorted.sort();
    if let Some(w) = sorted.windows(2).find(|w| w[0] == w[1]) {
        return Err(format!("Two columns would be named {}.", w[0]));
    }
    if names.is_empty() {
        return Err("A table needs at least one column.".into());
    }
    Ok(())
}

/// Text types can carry a collation; others can't.
pub fn is_text_type(t: &str) -> bool {
    let t = t.to_ascii_lowercase();
    t.contains("char") || t.contains("text") || t.starts_with("enum") || t.starts_with("set")
}

/// The index an edit refers to, as it is now.
pub fn index<'a>(t: &'a TableStructure, name: &str) -> Check<&'a IndexInfo> {
    t.indexes.iter().find(|i| i.name == name).ok_or_else(|| format!("No index named {name}. Refresh and try again."))
}

/// `a`, `b` DESC: an index's column list.
pub fn index_columns(d: &dyn Dialect, columns: &[String]) -> String {
    columns
        .iter()
        .map(|c| match c.strip_suffix(" DESC") {
            Some(name) => format!("{} DESC", d.quote(name)),
            None => d.quote(c),
        })
        .collect::<Vec<_>>()
        .join(", ")
}
