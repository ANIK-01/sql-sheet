//! Rows are read with Postgres' simple query protocol, so values arrive in text form.
//! Here they become numbers, booleans, text or binary cells based on the column type.

use crate::core::{value, Cell, Row};
use sqlx::postgres::PgRow;
use sqlx::{Column, Row as _, TypeInfo, ValueRef};

fn hex_decode(s: &str) -> Option<Vec<u8>> {
    if s.len() % 2 != 0 {
        return None;
    }
    (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).ok()).collect()
}

fn cell(type_name: &str, raw: Option<&str>) -> Cell {
    let Some(s) = raw else { return value::null() };
    match type_name.to_ascii_uppercase().as_str() {
        "INT2" | "INT4" | "INT8" | "OID" => s.parse::<i64>().map(value::int).unwrap_or_else(|_| value::text(s)),
        "FLOAT4" | "FLOAT8" => s.parse::<f64>().map(value::float).unwrap_or_else(|_| value::text(s)),
        "NUMERIC" => value::text(s), // exact, e.g. 12.50 (Excel export still gets a number)
        "BOOL" => value::boolean(s == "t" || s == "true"),
        "BYTEA" => match s.strip_prefix("\\x").and_then(hex_decode) {
            Some(bytes) => value::bytes(&bytes),
            None => value::text(s),
        },
        _ => value::text(s),
    }
}

pub fn columns(r: &PgRow) -> Vec<String> {
    r.columns().iter().map(|c| c.name().to_string()).collect()
}

pub fn row(r: &PgRow) -> Row {
    (0..r.len())
        .map(|i| {
            let ty = r.column(i).type_info().name().to_string();
            match r.try_get_raw(i) {
                Ok(v) if v.is_null() => value::null(),
                // text format: every value is the server's UTF-8 text
                Ok(_) => cell(&ty, r.try_get_unchecked::<&str, _>(i).ok()),
                Err(_) => value::null(),
            }
        })
        .collect()
}
