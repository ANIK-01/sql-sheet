use crate::core::{value, Cell, Param};
use rusqlite::types::ValueRef;

pub fn cell(v: ValueRef<'_>) -> Cell {
    match v {
        ValueRef::Null => value::null(),
        ValueRef::Integer(i) => value::int(i),
        ValueRef::Real(f) => value::float(f),
        ValueRef::Text(t) => value::text(String::from_utf8_lossy(t)),
        ValueRef::Blob(b) => value::bytes(b),
    }
}

pub fn params(p: &[Param]) -> Vec<&dyn rusqlite::ToSql> {
    p.iter().map(|Param::Text(s)| s as &dyn rusqlite::ToSql).collect()
}
