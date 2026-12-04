//! Paging, sorting, filtering and counting SQL, written once for every database.
//! Drivers only supply a `Dialect`.

use super::{Column, Dialect, PageRequest, Param, TableRef};

#[derive(Debug, Clone)]
pub struct Statement {
    pub sql: String,
    pub params: Vec<Param>,
}

/// Escapes LIKE wildcards so the filter text is matched literally.
fn like_pattern(filter: &str) -> String {
    let mut p = String::from("%");
    for c in filter.trim().chars() {
        if matches!(c, '\\' | '%' | '_') {
            p.push('\\');
        }
        p.push(c);
    }
    p.push('%');
    p
}

/// `WHERE col1 LIKE ? OR col2 LIKE ? ...` matching the filter text in any column.
pub fn filter_clause(d: &dyn Dialect, columns: &[Column], filter: &str) -> Statement {
    if filter.trim().is_empty() || columns.is_empty() {
        return Statement { sql: String::new(), params: vec![] };
    }
    let pattern = like_pattern(filter);
    let inline = d.inline_text(&pattern);
    let mut params = Vec::with_capacity(columns.len());
    let parts: Vec<String> = columns
        .iter()
        .enumerate()
        .map(|(i, c)| {
            let value = match &inline {
                Some(lit) => lit.clone(),
                None => {
                    params.push(Param::Text(pattern.clone()));
                    d.param(i + 1)
                }
            };
            format!("{} {} {}{}", d.as_text(&d.quote(&c.name)), d.like(), value, d.like_escape())
        })
        .collect();
    Statement { sql: format!(" WHERE {}", parts.join(" OR ")), params }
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
    let w = filter_clause(d, columns, &req.filter);
    Statement { sql: format!("SELECT * FROM {}{}{}", d.table(t), w.sql, order_clause(d, req)), params: w.params }
}

/// One page.
pub fn select_page(d: &dyn Dialect, t: &TableRef, columns: &[Column], req: &PageRequest) -> Statement {
    let mut s = select_all(d, t, columns, req);
    s.sql.push_str(&format!(" LIMIT {} OFFSET {}", req.limit.max(1), req.offset));
    s
}

/// Number of rows matching the filter.
pub fn count(d: &dyn Dialect, t: &TableRef, columns: &[Column], filter: &str) -> Statement {
    let w = filter_clause(d, columns, filter);
    Statement { sql: format!("SELECT COUNT(*) FROM {}{}", d.table(t), w.sql), params: w.params }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::core::dialect::quote_with;

    struct Test;
    impl Dialect for Test {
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
            Column { name: "id".into(), type_name: "int".into() },
            Column { name: "na\"me".into(), type_name: "text".into() },
        ]
    }

    #[test]
    fn page_with_filter_and_sort() {
        let t = TableRef { db: None, schema: Some("public".into()), name: "users".into() };
        let req = PageRequest { offset: 200, limit: 100, sort: Some("id".into()), desc: true, filter: "50%_off".into() };
        let s = select_page(&Test, &t, &cols(), &req);
        assert_eq!(
            s.sql,
            r#"SELECT * FROM "public"."users" WHERE CAST("id" AS TEXT) LIKE $1 OR CAST("na""me" AS TEXT) LIKE $2 ORDER BY "id" DESC LIMIT 100 OFFSET 200"#
        );
        match &s.params[0] {
            Param::Text(p) => assert_eq!(p, r"%50\%\_off%"),
        }
        let c = count(&Test, &t, &cols(), "");
        assert_eq!(c.sql, r#"SELECT COUNT(*) FROM "public"."users""#);
        assert!(c.params.is_empty());
    }
}
