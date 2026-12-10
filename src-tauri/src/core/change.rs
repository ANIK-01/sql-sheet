//! SQL for changes: create and drop databases and tables, empty a table, delete rows.
//! Every builder checks its input first and answers with a message a person can act on.
//! The readable SQL is shown before anything runs; Run SQL is what the app executes.

use super::query::{is_number, is_numeric_type, where_clause, Render};
use super::value::to_text;
use super::{Cell, Column, ColumnDefault, DatabaseOptions, Dialect, PageRequest, TableDef, TableRef};

type Check<T> = Result<T, String>;

/// Literals safe to run without bound parameters: the inline form where the database has
/// one (MySQL, Postgres), plain quoted text otherwise (SQLite has no backslash escapes).
fn exec_render(d: &dyn Dialect) -> Render {
    if d.inline_text("").is_some() { Render::Run } else { Render::Readable }
}

fn name_ok(what: &str, name: &str) -> Check<()> {
    if name.trim().is_empty() {
        return Err(format!("Enter a {what} name."));
    }
    if name != name.trim() {
        return Err(format!("The {what} name starts or ends with a space."));
    }
    if name.chars().count() > 64 || name.contains('\0') {
        return Err(format!("The {what} name is too long."));
    }
    Ok(())
}

/// Charset, collation and encoding names go into SQL as they are, so only plain words.
fn word_ok(what: &str, v: &str) -> Check<()> {
    if v.is_empty() || v.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        Ok(())
    } else {
        Err(format!("{what} can only hold letters, digits, _ and -."))
    }
}

pub fn create_database(d: &dyn Dialect, name: &str, o: &DatabaseOptions) -> Check<String> {
    name_ok("database", name)?;
    word_ok("Character set", &o.charset)?;
    word_ok("Collation", &o.collation)?;
    word_ok("Encoding", &o.encoding)?;
    d.create_database(name, o).map(|s| format!("{s};")).ok_or_else(|| "This database can't hold other databases.".to_string())
}

pub fn drop_database(d: &dyn Dialect, name: &str) -> Check<String> {
    if d.system_databases().iter().any(|s| s.eq_ignore_ascii_case(name)) {
        return Err(format!("{name} is a system database and can't be deleted."));
    }
    Ok(format!("DROP DATABASE {};", d.quote(name)))
}

pub fn drop_table(d: &dyn Dialect, t: &TableRef) -> String {
    format!("DROP TABLE {};", d.table(t))
}

pub fn empty_table(d: &dyn Dialect, t: &TableRef) -> String {
    format!("{};", d.empty_table(&d.table(t)))
}

fn is_integer_type(t: &str) -> bool {
    let t = t.to_ascii_lowercase();
    t.contains("int") || t.contains("serial")
}

fn is_bool_type(t: &str) -> bool {
    let t = t.to_ascii_lowercase();
    t.starts_with("bool")
}

fn default_sql(d: &dyn Dialect, c: &ColumnDef) -> Check<String> {
    Ok(match &c.default {
        ColumnDefault::None => String::new(),
        ColumnDefault::Null if !c.nullable => return Err(format!("{}: a NULL default needs Null allowed.", c.name)),
        ColumnDefault::Null => " DEFAULT NULL".into(),
        ColumnDefault::Now => " DEFAULT CURRENT_TIMESTAMP".into(),
        ColumnDefault::Value(v) if is_numeric_type(&c.type_name) && is_number(v) => format!(" DEFAULT {}", v.trim()),
        ColumnDefault::Value(v) if is_numeric_type(&c.type_name) => return Err(format!("{}: the default must be a number.", c.name)),
        ColumnDefault::Value(v) if is_bool_type(&c.type_name) && matches!(v.trim().to_ascii_lowercase().as_str(), "true" | "false") => {
            format!(" DEFAULT {}", v.trim().to_ascii_uppercase())
        }
        ColumnDefault::Value(v) => format!(" DEFAULT {}", d.readable_text(v)),
    })
}

use super::ColumnDef;

/// CREATE TABLE from the designer.
pub fn create_table(d: &dyn Dialect, t: &TableRef, def: &TableDef) -> Check<String> {
    name_ok("table", &def.name)?;
    if def.columns.is_empty() {
        return Err("Add at least one column.".into());
    }
    let mut seen = std::collections::HashSet::new();
    for c in &def.columns {
        name_ok("column", &c.name)?;
        if !seen.insert(c.name.to_lowercase()) {
            return Err(format!("Two columns are named {}.", c.name));
        }
        let ty = c.type_name.trim();
        if ty.is_empty() || !ty.chars().next().is_some_and(|ch| ch.is_ascii_alphabetic()) || !ty.chars().all(|ch| ch.is_ascii_alphanumeric() || ch == ' ' || ch == '_') {
            return Err(format!("{}: choose a type.", c.name));
        }
        let len = c.length.replace(' ', "");
        if len.is_empty() && d.needs_length(ty) {
            return Err(format!("{}: {} needs a length, like 255.", c.name, ty.to_ascii_uppercase()));
        }
        if !len.is_empty() && !len.split(',').all(|p| !p.is_empty() && p.chars().all(|ch| ch.is_ascii_digit())) || len.split(',').count() > 2 {
            return Err(format!("{}: length must be a number, like 120 or 10,2.", c.name));
        }
    }
    let autos: Vec<&ColumnDef> = def.columns.iter().filter(|c| c.auto).collect();
    let pks: Vec<&ColumnDef> = def.columns.iter().filter(|c| c.primary).collect();
    if autos.len() > 1 {
        return Err("Only one column can be Auto.".into());
    }
    if let Some(a) = autos.first() {
        if !is_integer_type(&a.type_name) {
            return Err(format!("{}: Auto needs a whole-number type such as INT.", a.name));
        }
        if !a.primary {
            return Err(format!("{}: an Auto column must be the primary key (tick PK).", a.name));
        }
        if d.auto_is_primary_key() && pks.len() > 1 {
            return Err(format!("{}: in SQLite an Auto column must be the only primary key column.", a.name));
        }
    }

    let mut lines = Vec::new();
    for c in &def.columns {
        let len = c.length.replace(' ', "");
        let ty = if len.is_empty() { c.type_name.trim().to_string() } else { format!("{}({len})", c.type_name.trim()) };
        let body = if c.auto {
            d.auto_column(&ty)
        } else {
            let null = if c.nullable && !c.primary { " NULL" } else { " NOT NULL" };
            format!("{ty}{null}{}", default_sql(d, c)?)
        };
        lines.push(format!("  {} {body}", d.quote(&c.name)));
    }
    let inline_pk = d.auto_is_primary_key() && !autos.is_empty();
    if !pks.is_empty() && !inline_pk {
        let names: Vec<String> = pks.iter().map(|c| d.quote(&c.name)).collect();
        lines.push(format!("  PRIMARY KEY ({})", names.join(", ")));
    }
    Ok(format!("CREATE TABLE {} (\n{}\n);", d.table(t), lines.join(",\n")))
}

fn is_binary_type(t: &str) -> bool {
    let t = t.to_ascii_lowercase();
    ["blob", "binary", "bytea", "image"].iter().any(|k| t.contains(k))
}

/// The SQL for one cell's value, or None for NULL.
fn cell_literal(d: &dyn Dialect, col: &Column, cell: &Cell, render: Render) -> Option<String> {
    match cell {
        Cell::Null => None,
        Cell::Number(n) => Some(n.to_string()),
        Cell::Bool(b) => Some(if *b { "TRUE".into() } else { "FALSE".into() }),
        other => {
            let text = to_text(other);
            if is_numeric_type(&col.type_name) && is_number(&text) {
                Some(text.trim().to_string())
            } else {
                Some(match render {
                    Render::Readable => d.readable_text(&text),
                    Render::Run => d.typed(d.exec_text(&text), &col.type_name),
                })
            }
        }
    }
}

/// Statements for chosen rows and how the rows are found (shown in the preview).
pub struct RowPlan {
    pub statements: Vec<String>,
    pub how: String,
}

/// DELETE for rows picked in the grid. `names` are the page's columns, `rows` its values.
/// With a primary key the rows are found by it; without one, by every value they hold.
pub fn delete_rows(d: &dyn Dialect, t: &TableRef, cols: &[Column], names: &[String], rows: &[Vec<Cell>], render: Render) -> Check<RowPlan> {
    if rows.is_empty() {
        return Err("Tick the rows to delete first.".into());
    }
    let render = if render == Render::Run { exec_render(d) } else { render };
    let table = d.table(t);
    let at = |name: &str| names.iter().position(|n| n == name);
    let pk: Vec<(&Column, usize)> = cols.iter().filter(|c| c.primary).filter_map(|c| at(&c.name).map(|i| (c, i))).collect();
    let pk_complete = !pk.is_empty() && pk.len() == cols.iter().filter(|c| c.primary).count();

    if pk_complete {
        // each row's key values, in key-column order
        let mut keys: Vec<Vec<String>> = Vec::new();
        for r in rows {
            let vals: Option<Vec<String>> = pk.iter().map(|(c, i)| cell_literal(d, c, r.get(*i).unwrap_or(&Cell::Null), render)).collect();
            keys.push(vals.ok_or("A row has an empty primary key, so it can't be found.")?);
        }
        let cond = if pk.len() == 1 {
            let vals: Vec<String> = keys.iter().map(|k| k[0].clone()).collect();
            format!("{} IN ({})", d.quote(&pk[0].0.name), vals.join(", "))
        } else {
            keys.iter()
                .map(|k| {
                    let parts: Vec<String> = pk.iter().zip(k).map(|((c, _), v)| format!("{} = {v}", d.quote(&c.name))).collect();
                    format!("({})", parts.join(" AND "))
                })
                .collect::<Vec<_>>()
                .join("\n   OR ")
        };
        let names: Vec<&str> = pk.iter().map(|(c, _)| c.name.as_str()).collect();
        return Ok(RowPlan {
            statements: vec![format!("DELETE FROM {table}\nWHERE {cond};")],
            how: format!("Rows are found by the primary key {}.", names.join(", ")),
        });
    }

    let matchable = comparable(cols, &at);
    if matchable.is_empty() {
        return Err("This table has no primary key and no columns that can be compared.".into());
    }
    let statements = rows.iter().map(|r| format!("{};", d.delete_first(&table, &match_all(d, &matchable, r, render)))).collect();
    Ok(RowPlan {
        statements,
        how: "This table has no primary key, so each row is found by all its values. If two rows are exactly alike, one of them is deleted.".into(),
    })
}

/// Columns a row can be found by when it has no primary key (binary ones can't be compared).
fn comparable<'a>(cols: &'a [Column], at: &dyn Fn(&str) -> Option<usize>) -> Vec<(&'a Column, usize)> {
    cols.iter().filter(|c| !is_binary_type(&c.type_name)).filter_map(|c| at(&c.name).map(|i| (c, i))).collect()
}

/// WHERE for a row found by all its values.
fn match_all(d: &dyn Dialect, matchable: &[(&Column, usize)], r: &[Cell], render: Render) -> String {
    let conds: Vec<String> = matchable
        .iter()
        .map(|(c, i)| {
            let q = d.quote(&c.name);
            let cell = r.get(*i).unwrap_or(&Cell::Null);
            match cell_literal(d, c, cell, render) {
                None => format!("{q} IS NULL"),
                Some(l) if matches!(cell, Cell::Number(_) | Cell::Bool(_)) || (is_numeric_type(&c.type_name) && is_number(&to_text(cell))) => format!("{q} = {l}"),
                Some(_) => {
                    // compare as text: the grid shows values as the database prints them
                    let text = to_text(cell);
                    let (e, l) = match render {
                        Render::Readable => (d.as_text_readable(&q), d.readable_text(&text)),
                        Render::Run => (d.as_text(&q), d.exec_text(&text)),
                    };
                    format!("{e} = {l}")
                }
            }
        })
        .collect();
    conds.join(" AND ")
}

/// The value a cell gets, as SQL: NULL, a number, or text the database turns into the column's type.
fn new_value(d: &dyn Dialect, col: &Column, value: Option<&str>, render: Render) -> String {
    match value {
        None => "NULL".into(),
        Some(v) if is_numeric_type(&col.type_name) && is_number(v) => v.trim().to_string(),
        Some(v) => match render {
            Render::Readable => d.readable_text(v),
            Render::Run => d.typed(d.exec_text(v), &col.type_name),
        },
    }
}

/// UPDATE of one cell edited in its popup. `names`/`row` are the page's columns and the row's
/// values as shown; the row is found by its primary key, or by all its values without one.
pub fn update_cell(d: &dyn Dialect, t: &TableRef, cols: &[Column], names: &[String], row: &[Cell], column: &str, value: Option<&str>, render: Render) -> Check<RowPlan> {
    update_row(d, t, cols, names, row, &[(column.to_string(), value.map(String::from))], render)
}

/// UPDATE of one row with several edited cells (`sets`: column and new value, None = NULL).
pub fn update_row(d: &dyn Dialect, t: &TableRef, cols: &[Column], names: &[String], row: &[Cell], sets: &[(String, Option<String>)], render: Render) -> Check<RowPlan> {
    let render = if render == Render::Run { exec_render(d) } else { render };
    if sets.is_empty() {
        return Err("Nothing to change.".into());
    }
    let mut parts = Vec::new();
    for (column, value) in sets {
        let col = cols.iter().find(|c| c.name == *column).ok_or_else(|| format!("No column named {column}."))?;
        if let Some(v) = value {
            if is_numeric_type(&col.type_name) && !v.trim().is_empty() && !is_number(v) {
                return Err(format!("{column} needs a number."));
            }
        }
        parts.push(format!("{} = {}", d.quote(column), new_value(d, col, value.as_deref(), render)));
    }
    let set = parts.join(", ");
    let table = d.table(t);
    let at = |name: &str| names.iter().position(|n| n == name);
    let keys: Vec<&Column> = cols.iter().filter(|c| c.primary).collect();
    if !keys.is_empty() && keys.iter().all(|c| at(&c.name).is_some()) {
        let mut conds = Vec::new();
        for c in &keys {
            let l = cell_literal(d, c, row.get(at(&c.name).unwrap_or(0)).unwrap_or(&Cell::Null), render).ok_or("This row has an empty primary key, so it can't be found.")?;
            conds.push(format!("{} = {l}", d.quote(&c.name)));
        }
        let names: Vec<&str> = keys.iter().map(|c| c.name.as_str()).collect();
        return Ok(RowPlan {
            statements: vec![format!("UPDATE {table}\nSET {set}\nWHERE {};", conds.join(" AND "))],
            how: format!("Rows are found by the primary key {}.", names.join(", ")),
        });
    }
    let matchable = comparable(cols, &at);
    if matchable.is_empty() {
        return Err("This table has no primary key and no columns that can be compared.".into());
    }
    Ok(RowPlan {
        statements: vec![format!("{};", d.update_first(&table, &set, &match_all(d, &matchable, row, render)))],
        how: "This table has no primary key, so each row is found by all its values. If two rows are exactly alike, only one of them changes.".into(),
    })
}

/// DELETE of every row matching the grid's filters. Refuses without a filter.
pub fn delete_matching(d: &dyn Dialect, t: &TableRef, cols: &[Column], req: &PageRequest, render: Render) -> Check<String> {
    if !req.has_filter() {
        return Err("Set a filter first: this deletes every row that matches it.".into());
    }
    let render = if render == Render::Run { exec_render(d) } else { render };
    let w = where_clause(d, cols, req, render);
    Ok(format!("DELETE FROM {}{};", d.table(t), w.sql))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::drivers::{mysql::dialect::MySqlDialect, postgres::dialect::PgDialect, sqlite::dialect::SqliteDialect};
    use serde_json::json;

    fn col(name: &str, ty: &str, primary: bool) -> Column {
        Column { name: name.into(), type_name: ty.into(), primary, ..Default::default() }
    }
    fn cdef(name: &str, ty: &str, len: &str) -> ColumnDef {
        ColumnDef { name: name.into(), type_name: ty.into(), length: len.into(), ..Default::default() }
    }

    #[test]
    fn create_table_per_database() {
        let mut id = cdef("id", "INT", "");
        id.primary = true;
        id.auto = true;
        let mut price = cdef("price", "DECIMAL", "10,2");
        price.default = ColumnDefault::Value("0".into());
        let mut note = cdef("note", "TEXT", "");
        note.nullable = true;
        let mut at = cdef("created_at", "DATETIME", "");
        at.default = ColumnDefault::Now;
        let def = TableDef { name: "products".into(), columns: vec![id, cdef("name", "VARCHAR", "120"), price, note, at] };
        let my = create_table(&MySqlDialect, &MySqlDialect.new_table(Some("shop"), "products"), &def).unwrap();
        assert_eq!(my, "CREATE TABLE `shop`.`products` (\n  `id` INT NOT NULL AUTO_INCREMENT,\n  `name` VARCHAR(120) NOT NULL,\n  `price` DECIMAL(10,2) NOT NULL DEFAULT 0,\n  `note` TEXT NULL,\n  `created_at` DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,\n  PRIMARY KEY (`id`)\n);");
        let lite = create_table(&SqliteDialect, &SqliteDialect.new_table(Some("main"), "products"), &def).unwrap();
        assert!(lite.starts_with("CREATE TABLE \"products\" (\n  \"id\" INTEGER PRIMARY KEY,") && !lite.contains("PRIMARY KEY (\"id\")"), "{lite}");
        let pg = create_table(&PgDialect, &PgDialect.new_table(Some("shop"), "products"), &def).unwrap();
        assert!(pg.contains("\"id\" INT GENERATED BY DEFAULT AS IDENTITY") && pg.contains("PRIMARY KEY (\"id\")"), "{pg}");
    }

    #[test]
    fn create_table_checks() {
        let t = SqliteDialect.new_table(None, "t");
        let def = |cols: Vec<ColumnDef>| TableDef { name: "t".into(), columns: cols };
        assert!(create_table(&SqliteDialect, &t, &def(vec![])).unwrap_err().contains("at least one"));
        assert!(create_table(&SqliteDialect, &t, &def(vec![cdef("a", "INT", ""), cdef("A", "INT", "")])).unwrap_err().contains("Two columns"));
        let mut auto = cdef("a", "TEXT", "");
        auto.auto = true;
        auto.primary = true;
        assert!(create_table(&SqliteDialect, &t, &def(vec![auto])).unwrap_err().contains("whole-number"));
        assert!(create_table(&SqliteDialect, &t, &def(vec![cdef("a", "VARCHAR", "abc")])).unwrap_err().contains("length"));
        assert!(create_table(&SqliteDialect, &t, &def(vec![cdef("a", "INT); DROP", "")])).unwrap_err().contains("type"));
        let my = MySqlDialect.new_table(Some("x"), "t");
        assert!(create_table(&MySqlDialect, &my, &def(vec![cdef("a", "VARCHAR", "")])).unwrap_err().contains("needs a length"));
    }

    #[test]
    fn databases() {
        let o = DatabaseOptions { charset: "utf8mb4".into(), collation: "utf8mb4_unicode_ci".into(), ..Default::default() };
        assert_eq!(create_database(&MySqlDialect, "inv", &o).unwrap(), "CREATE DATABASE `inv` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;");
        assert!(create_database(&MySqlDialect, "inv", &DatabaseOptions { charset: "x; DROP".into(), ..Default::default() }).is_err());
        assert!(create_database(&SqliteDialect, "x", &o).is_err());
        assert!(drop_database(&MySqlDialect, "MySQL").unwrap_err().contains("system"));
        assert_eq!(drop_database(&PgDialect, "inv").unwrap(), "DROP DATABASE \"inv\";");
    }

    #[test]
    fn delete_by_key_and_by_values() {
        let t = TableRef { db: None, schema: None, name: "orders".into() };
        let names = vec!["id".to_string(), "status".to_string()];
        let rows = vec![vec![json!(7), json!("it's")], vec![json!(9), json!(null)]];
        let keyed = [col("id", "INTEGER", true), col("status", "TEXT", false)];
        let p = delete_rows(&SqliteDialect, &t, &keyed, &names, &rows, Render::Readable).unwrap();
        assert_eq!(p.statements, vec!["DELETE FROM \"orders\"\nWHERE \"id\" IN (7, 9);"]);
        let plain = [col("id", "INTEGER", false), col("status", "TEXT", false)];
        let p = delete_rows(&SqliteDialect, &t, &plain, &names, &rows, Render::Run).unwrap();
        assert_eq!(p.statements[0], "DELETE FROM \"orders\" WHERE rowid IN (SELECT rowid FROM \"orders\" WHERE \"id\" = 7 AND \"status\" = 'it''s' LIMIT 1);");
        assert!(p.statements[1].contains("\"status\" IS NULL"));
        let all = PageRequest::default();
        assert!(delete_matching(&SqliteDialect, &t, &plain, &all, Render::Run).is_err());
    }
}
