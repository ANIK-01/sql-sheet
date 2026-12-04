//! Rows are read with MySQL's text protocol, so every value arrives as the server's own text.
//! Here it becomes a number, text or binary cell based on the column type.

use crate::core::{value, Cell, Row};
use sqlx::mysql::MySqlRow;
use sqlx::{Column, Row as _, TypeInfo, ValueRef};

fn cell(type_name: &str, raw: Option<&[u8]>) -> Cell {
    let Some(b) = raw else { return value::null() };
    let t = type_name.to_ascii_uppercase();
    let text = || String::from_utf8_lossy(b).into_owned();
    if t.contains("INT") || t == "YEAR" {
        let s = text();
        return s.parse::<i64>().map(value::int).or_else(|_| s.parse::<u64>().map(value::uint)).unwrap_or_else(|_| value::text(s));
    }
    if t == "FLOAT" || t == "DOUBLE" || t == "REAL" {
        return text().parse::<f64>().map(value::float).unwrap_or_else(|_| value::text(text()));
    }
    if t == "DECIMAL" || t == "NUMERIC" || t == "NEWDECIMAL" {
        return value::text(text()); // exact, e.g. 482.50 (Excel export still gets a number)
    }
    if t == "BIT" {
        return value::uint(b.iter().fold(0u64, |acc, x| (acc << 8) | *x as u64));
    }
    if t.contains("BLOB") || t.contains("BINARY") || t == "GEOMETRY" {
        return match std::str::from_utf8(b) {
            Ok(s) if !s.chars().any(|c| c.is_control() && !c.is_whitespace()) => value::text(s),
            _ => value::bytes(b),
        };
    }
    value::text(text())
}

pub fn columns(r: &MySqlRow) -> Vec<String> {
    r.columns().iter().map(|c| c.name().to_string()).collect()
}

pub fn row(r: &MySqlRow) -> Row {
    (0..r.len())
        .map(|i| {
            let ty = r.column(i).type_info().name().to_string();
            match r.try_get_raw(i) {
                Ok(v) if v.is_null() => value::null(),
                Ok(_) => cell(&ty, r.try_get_unchecked::<&[u8], _>(i).ok()),
                Err(_) => value::null(),
            }
        })
        .collect()
}
