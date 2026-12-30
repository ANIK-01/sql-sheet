//! Paging, sorting, filtering, counting and inserting SQL, written once for every database.
//! Drivers only supply a `Dialect`.

use super::{Column, ColumnFilter, Dialect, FilterOp, PageRequest, Param, TableRef};

#[derive(Debug, Clone)]
pub struct Statement {
    pub sql: String,
    pub params: Vec<Param>,
}

/// Run: SQL the app sends (safe literals or bound parameters).
/// Readable: SQL a person copies, with plain literals, ready to paste and run.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Render {
    Run,
    Readable,
}

/// Columns whose values compare as numbers.
pub fn is_numeric_type(type_name: &str) -> bool {
    let t = type_name.to_ascii_lowercase();
    ["int", "dec", "numeric", "float", "double", "real", "serial", "number"].iter().any(|k| t.contains(k)) && !t.contains("interval") && !t.contains("point")
}

/// A plain decimal number, safe to write into SQL as it is.
pub fn is_number(v: &str) -> bool {
    let v = v.trim();
    let digits = v.strip_prefix(['-', '+']).unwrap_or(v);
    let mut parts = digits.splitn(2, '.');
    let (a, b) = (parts.next().unwrap_or(""), parts.next());
    !digits.is_empty()
        && a.chars().all(|c| c.is_ascii_digit())
        && b.is_none_or(|b| b.chars().all(|c| c.is_ascii_digit()))
        && (!a.is_empty() || b.is_some_and(|b| !b.is_empty()))
}

/// Escapes LIKE wildcards so the text is matched literally.
fn like_pattern(text: &str, start: bool, end: bool) -> String {
    let mut p = String::new();
    if start {
        p.push('%');
    }
    for c in text.chars() {
        if matches!(c, '\\' | '%' | '_') {
            p.push('\\');
        }
        p.push(c);
    }
    if end {
        p.push('%');
    }
    p
}

/// Builds a WHERE clause, collecting bound parameters for databases that use them.
struct Where<'a> {
    d: &'a dyn Dialect,
    render: Render,
    parts: Vec<String>,
    params: Vec<Param>,
}

impl<'a> Where<'a> {
    fn new(d: &'a dyn Dialect, render: Render) -> Self {
        Where { d, render, parts: vec![], params: vec![] }
    }

    fn lit(&mut self, v: &str) -> String {
        match self.render {
            Render::Readable => self.d.readable_text(v),
            Render::Run => match self.d.inline_text(v) {
                Some(l) => l,
                None => {
                    self.params.push(Param::Text(v.to_string()));
                    self.d.param(self.params.len())
                }
            },
        }
    }

    fn text(&self, quoted: &str) -> String {
        match self.render {
            Render::Run => self.d.as_text(quoted),
            Render::Readable => self.d.as_text_readable(quoted),
        }
    }

    fn like(&mut self, expr: &str, pattern: &str) -> String {
        let lit = self.lit(pattern);
        // the escape clause is only needed when the text had a wildcard to escape
        let esc = if pattern.contains('\\') { self.d.like_escape() } else { "" };
        format!("{expr} {} {lit}{esc}", self.d.like())
    }

    /// Text typed in Filter rows: found in any column.
    fn search(&mut self, columns: &[Column], filter: &str) {
        let filter = filter.trim();
        if filter.is_empty() || columns.is_empty() {
            return;
        }
        let pattern = like_pattern(filter, true, true);
        let any: Vec<String> = columns
            .iter()
            .map(|c| {
                let e = self.text(&self.d.quote(&c.name));
                self.like(&e, &pattern)
            })
            .collect();
        self.parts.push(if any.len() == 1 { any[0].clone() } else { format!("({})", any.join(" OR ")) });
    }

    /// Left and right side of a comparison: numbers as numbers, everything else as text.
    fn operands(&mut self, col: &Column, values: &[&str]) -> (String, Vec<String>) {
        let q = self.d.quote(&col.name);
        let numeric = (col.type_name.is_empty() || is_numeric_type(&col.type_name)) && values.iter().all(|v| is_number(v));
        if numeric {
            (q, values.iter().map(|v| v.trim().to_string()).collect())
        } else {
            let lhs = self.text(&q);
            (lhs, values.iter().map(|v| self.lit(v)).collect())
        }
    }

    fn column(&mut self, col: &Column, f: &ColumnFilter) {
        let q = self.d.quote(&col.name);
        let v = f.value.as_str();
        if !f.op.no_value() && v.is_empty() && f.op != FilterOp::Equals && f.op != FilterOp::NotEquals {
            return; // nothing typed yet
        }
        let part = match f.op {
            FilterOp::Contains | FilterOp::StartsWith | FilterOp::EndsWith | FilterOp::NotContains => {
                let (s, e) = match f.op {
                    FilterOp::StartsWith => (false, true),
                    FilterOp::EndsWith => (true, false),
                    _ => (true, true),
                };
                let expr = self.text(&q);
                let like = self.like(&expr, &like_pattern(v, s, e));
                if f.op == FilterOp::NotContains { format!("({q} IS NULL OR NOT ({like}))") } else { like }
            }
            FilterOp::Equals | FilterOp::Gt | FilterOp::Gte | FilterOp::Lt | FilterOp::Lte => {
                let (l, r) = self.operands(col, &[v]);
                let op = match f.op {
                    FilterOp::Gt => ">",
                    FilterOp::Gte => ">=",
                    FilterOp::Lt => "<",
                    FilterOp::Lte => "<=",
                    _ => "=",
                };
                format!("{l} {op} {}", r[0])
            }
            FilterOp::NotEquals => {
                let (l, r) = self.operands(col, &[v]);
                format!("({q} IS NULL OR {l} <> {})", r[0])
            }
            FilterOp::Between => {
                if f.value2.is_empty() {
                    return;
                }
                let (l, r) = self.operands(col, &[v, &f.value2]);
                format!("{l} BETWEEN {} AND {}", r[0], r[1])
            }
            FilterOp::Empty => {
                let (e, empty) = (self.text(&q), self.lit(""));
                format!("({q} IS NULL OR {e} = {empty})")
            }
            FilterOp::NotEmpty => {
                let (e, empty) = (self.text(&q), self.lit(""));
                format!("({q} IS NOT NULL AND {e} <> {empty})")
            }
            FilterOp::IsNull => format!("{q} IS NULL"),
            FilterOp::NotNull => format!("{q} IS NOT NULL"),
            FilterOp::In | FilterOp::NotIn => {
                let list = f.list();
                if list.is_empty() {
                    return;
                }
                let (l, r) = self.operands(col, &list);
                if f.op == FilterOp::In { format!("{l} IN ({})", r.join(", ")) } else { format!("({q} IS NULL OR {l} NOT IN ({}))", r.join(", ")) }
            }
        };
        self.parts.push(part);
    }

    /// `sep` joins the conditions: " AND " to run, a line break per condition to read.
    fn sql(&self, lead: &str, sep: &str) -> String {
        if self.parts.is_empty() { String::new() } else { format!("{lead}{}", self.parts.join(sep)) }
    }
}

fn build_where<'a>(d: &'a dyn Dialect, columns: &[Column], req: &PageRequest, render: Render) -> Where<'a> {
    let mut w = Where::new(d, render);
    let on = req.searches(columns.iter().map(|c| c.name.as_str()));
    let searched: Vec<Column> = columns.iter().zip(on).filter(|(_, s)| *s).map(|(c, _)| c.clone()).collect();
    w.search(&searched, &req.filter);
    for f in &req.column_filters {
        if let Some(col) = columns.iter().find(|c| c.name == f.column) {
            w.column(col, f);
        }
    }
    w
}

/// The WHERE clause for the grid's filter text and column filters.
pub fn where_clause(d: &dyn Dialect, columns: &[Column], req: &PageRequest, render: Render) -> Statement {
    let w = build_where(d, columns, req, render);
    Statement { sql: w.sql(" WHERE ", " AND "), params: w.params }
}

fn order_clause(d: &dyn Dialect, req: &PageRequest) -> String {
    match &req.sort {
        Some(col) if !col.is_empty() => format!(
            " ORDER BY {} {}{}",
            d.quote(col),
            if req.desc { "DESC" } else { "ASC" },
            d.nulls_first(req.desc)
        ),
        _ => String::new(),
    }
}

/// Every row (filtered and sorted as requested). Used for exports.
pub fn select_all(d: &dyn Dialect, t: &TableRef, columns: &[Column], req: &PageRequest) -> Statement {
    select_exprs(d, t, columns, "*", req)
}

/// Same, reading `exprs` instead of every column as it is (e.g. binary columns as hex).
pub fn select_exprs(d: &dyn Dialect, t: &TableRef, columns: &[Column], exprs: &str, req: &PageRequest) -> Statement {
    let w = where_clause(d, columns, req, Render::Run);
    Statement { sql: format!("SELECT {exprs} FROM {}{}{}", d.table(t), w.sql, order_clause(d, req)), params: w.params }
}

/// One page.
pub fn select_page(d: &dyn Dialect, t: &TableRef, columns: &[Column], req: &PageRequest) -> Statement {
    let mut s = select_all(d, t, columns, req);
    s.sql.push_str(&format!(" LIMIT {} OFFSET {}", req.limit.max(1), req.offset));
    s
}

/// Number of rows matching the filters.
pub fn count(d: &dyn Dialect, t: &TableRef, columns: &[Column], req: &PageRequest) -> Statement {
    let w = where_clause(d, columns, req, Render::Run);
    Statement { sql: format!("SELECT COUNT(*) FROM {}{}", d.table(t), w.sql), params: w.params }
}

/// The grid's view as SQL a person can copy: `from` is a table name or `(query) AS q`.
pub fn readable_select(d: &dyn Dialect, from: &str, columns: &[Column], req: &PageRequest) -> String {
    let w = build_where(d, columns, req, Render::Readable);
    let mut sql = format!("SELECT * FROM {from}");
    sql.push_str(&w.sql("\nWHERE ", "\n  AND "));
    let order = order_clause(d, req);
    if !order.is_empty() {
        sql.push('\n');
        sql.push_str(order.trim_start());
    }
    sql.push(';');
    sql
}

/// INSERT of one row. `values` holds the columns to set (None = NULL); columns left out
/// take their default. Readable SQL is for the preview; Run SQL is what the app executes.
pub fn insert(d: &dyn Dialect, t: &TableRef, columns: &[Column], values: &[(String, Option<String>)], render: Render) -> String {
    let table = d.table(t);
    if values.is_empty() {
        return format!("{};", d.insert_defaults(&table));
    }
    let names: Vec<String> = values.iter().map(|(c, _)| d.quote(c)).collect();
    let vals: Vec<String> = values
        .iter()
        .map(|(c, v)| {
            let type_name = columns.iter().find(|x| &x.name == c).map(|x| x.type_name.as_str()).unwrap_or("");
            match v {
                None => "NULL".to_string(),
                Some(v) if is_numeric_type(type_name) && is_number(v) => v.trim().to_string(),
                Some(v) => match render {
                    Render::Readable => d.readable_text(v),
                    Render::Run => d.typed(d.exec_text(v), type_name),
                },
            }
        })
        .collect();
    let sep = if render == Render::Readable { "\n" } else { " " };
    format!("INSERT INTO {table} ({}){sep}VALUES ({});", names.join(", "), vals.join(", "))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::dialect::quote_with;

    struct Test;
    impl Dialect for Test {
        fn delete_first(&self, t: &str, w: &str) -> String {
            format!("DELETE FROM {t} WHERE {w} LIMIT 1")
        }
        fn update_first(&self, t: &str, s: &str, w: &str) -> String {
            format!("UPDATE {t} SET {s} WHERE {w} LIMIT 1")
        }
        fn quote(&self, i: &str) -> String {
            quote_with(i, '"')
        }
        fn as_text(&self, c: &str) -> String {
            format!("CAST({c} AS TEXT)")
        }
        fn param(&self, n: usize) -> String {
            format!("${n}")
        }
    }

    fn cols() -> Vec<Column> {
        vec![
            Column { name: "id".into(), type_name: "int".into(), ..Default::default() },
            Column { name: "na\"me".into(), type_name: "text".into(), ..Default::default() },
        ]
    }

    #[test]
    fn page_with_filter_and_sort() {
        let t = TableRef { db: None, schema: Some("public".into()), name: "users".into() };
        let req = PageRequest { offset: 200, limit: 100, sort: Some("id".into()), desc: true, filter: "50%_off".into(), ..Default::default() };
        let s = select_page(&Test, &t, &cols(), &req);
        assert_eq!(
            s.sql,
            r#"SELECT * FROM "public"."users" WHERE (CAST("id" AS TEXT) LIKE $1 OR CAST("na""me" AS TEXT) LIKE $2) ORDER BY "id" DESC LIMIT 100 OFFSET 200"#
        );
        match &s.params[0] {
            Param::Text(p) => assert_eq!(p, r"%50\%\_off%"),
        }
        let c = count(&Test, &t, &cols(), &PageRequest::default());
        assert_eq!(c.sql, r#"SELECT COUNT(*) FROM "public"."users""#);
        assert!(c.params.is_empty());
    }

    #[test]
    fn filter_in_searched_columns_only() {
        let t = TableRef { db: None, schema: None, name: "users".into() };
        let req = PageRequest { limit: 10, filter: "ab".into(), column_search: "ME".into(), ..Default::default() };
        let s = select_page(&Test, &t, &cols(), &req);
        assert_eq!(s.sql, r#"SELECT * FROM "users" WHERE CAST("na""me" AS TEXT) LIKE $1 LIMIT 10 OFFSET 0"#);
        assert_ne!(req.filter_key(), PageRequest { column_search: String::new(), ..req.clone() }.filter_key());
    }

    #[test]
    fn in_and_not_in() {
        let t = TableRef { db: None, schema: None, name: "orders".into() };
        let cols = vec![
            Column { name: "id".into(), type_name: "int unsigned".into(), ..Default::default() },
            Column { name: "status".into(), type_name: "varchar(20)".into(), ..Default::default() },
        ];
        let req = PageRequest {
            column_filters: vec![cf("id", FilterOp::In, "3\n7\r\n\n22\n7", ""), cf("status", FilterOp::NotIn, "paid\nit's", ""), cf("id", FilterOp::NotIn, "\n \n", "")],
            ..Default::default()
        };
        let run = count(&Test, &t, &cols, &req);
        assert_eq!(run.sql, r#"SELECT COUNT(*) FROM "orders" WHERE "id" IN (3, 7, 22) AND ("status" IS NULL OR CAST("status" AS TEXT) NOT IN ($1, $2))"#);
        let readable = readable_select(&Test, "\"orders\"", &cols, &req);
        assert!(readable.contains("\"id\" IN (3, 7, 22)"), "{readable}");
        assert!(readable.contains("NOT IN ('paid', 'it''s')"), "{readable}");
    }

    fn cf(column: &str, op: FilterOp, value: &str, value2: &str) -> ColumnFilter {
        ColumnFilter { column: column.into(), op, value: value.into(), value2: value2.into() }
    }

    #[test]
    fn column_filters_run_and_readable() {
        let t = TableRef { db: None, schema: None, name: "orders".into() };
        let cols = vec![
            Column { name: "total".into(), type_name: "decimal(12,2)".into(), ..Default::default() },
            Column { name: "status".into(), type_name: "varchar(20)".into(), ..Default::default() },
            Column { name: "code".into(), type_name: "varchar(9)".into(), ..Default::default() },
        ];
        let req = PageRequest {
            sort: Some("total".into()),
            desc: true,
            column_filters: vec![
                cf("status", FilterOp::Equals, "it's", ""),
                cf("total", FilterOp::Between, "10", "20.5"),
                cf("code", FilterOp::Gt, "007", ""),
                cf("status", FilterOp::StartsWith, "a_b", ""),
                cf("total", FilterOp::NotNull, "", ""),
                cf("total", FilterOp::Gt, "", ""), // nothing typed: ignored
            ],
            ..Default::default()
        };
        let run = count(&Test, &t, &cols, &req);
        assert_eq!(
            run.sql,
            r#"SELECT COUNT(*) FROM "orders" WHERE CAST("status" AS TEXT) = $1 AND "total" BETWEEN 10 AND 20.5 AND CAST("code" AS TEXT) > $2 AND CAST("status" AS TEXT) LIKE $3 AND "total" IS NOT NULL"#
        );
        assert_eq!(run.params.len(), 3);
        let readable = readable_select(&Test, "\"orders\"", &cols, &req);
        assert_eq!(
            readable,
            "SELECT * FROM \"orders\"\nWHERE CAST(\"status\" AS TEXT) = 'it''s'\n  AND \"total\" BETWEEN 10 AND 20.5\n  AND CAST(\"code\" AS TEXT) > '007'\n  AND CAST(\"status\" AS TEXT) LIKE 'a\\_b%'\n  AND \"total\" IS NOT NULL\nORDER BY \"total\" DESC;"
        );
    }

    #[test]
    fn insert_sql() {
        let t = TableRef { db: None, schema: None, name: "orders".into() };
        let cols = vec![
            Column { name: "total".into(), type_name: "decimal".into(), ..Default::default() },
            Column { name: "code".into(), type_name: "text".into(), ..Default::default() },
        ];
        let v = vec![("total".to_string(), Some("12.5".to_string())), ("code".to_string(), Some("0042".to_string())), ("note".to_string(), None)];
        assert_eq!(insert(&Test, &t, &cols, &v, Render::Readable), "INSERT INTO \"orders\" (\"total\", \"code\", \"note\")\nVALUES (12.5, '0042', NULL);");
        assert_eq!(insert(&Test, &t, &cols, &[], Render::Run), "INSERT INTO \"orders\" DEFAULT VALUES;");
        assert!(is_number("-3.25") && is_number(".5") && !is_number("1e5") && !is_number("") && !is_number("1.2.3") && !is_number("-"));
    }
}
