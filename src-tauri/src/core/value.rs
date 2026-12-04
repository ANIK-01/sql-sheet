//! Helpers drivers use to turn their native values into grid cells, so every driver
//! shows numbers, text, dates and binary data the same way.

use super::Cell;
use serde_json::{Number, Value};

/// Integers beyond 2^53 lose precision in JavaScript, so those travel as text.
pub fn int(v: i64) -> Cell {
    if v.unsigned_abs() <= 9_007_199_254_740_991 {
        Value::Number(v.into())
    } else {
        Value::String(v.to_string())
    }
}

pub fn uint(v: u64) -> Cell {
    if v <= 9_007_199_254_740_991 {
        Value::Number(v.into())
    } else {
        Value::String(v.to_string())
    }
}

pub fn float(v: f64) -> Cell {
    Number::from_f64(v).map(Value::Number).unwrap_or(Value::Null)
}

pub fn text(v: impl Into<String>) -> Cell {
    Value::String(v.into())
}

pub fn boolean(v: bool) -> Cell {
    Value::Bool(v)
}

/// Short binary values show as hex; long ones as a size note.
pub fn bytes(v: &[u8]) -> Cell {
    if v.len() <= 64 {
        let mut s = String::with_capacity(2 + v.len() * 2);
        s.push_str("0x");
        for b in v {
            s.push_str(&format!("{b:02X}"));
        }
        Value::String(s)
    } else {
        Value::String(format!("(binary {} bytes)", v.len()))
    }
}

pub fn null() -> Cell {
    Value::Null
}

/// The value of text that is a plain number ("42", "-3.50"), if Excel can hold it exactly
/// (at most 15 digits). Codes with leading zeros ("00123") are not numbers.
pub fn plain_number(s: &str) -> Option<f64> {
    let t = s.trim();
    let digits = t.strip_prefix('-').unwrap_or(t);
    let (int_part, frac) = match digits.split_once('.') {
        Some((i, f)) => (i, Some(f)),
        None => (digits, None),
    };
    let ok = !int_part.is_empty()
        && int_part.bytes().all(|b| b.is_ascii_digit())
        && !(int_part.len() > 1 && int_part.starts_with('0'))
        && frac.is_none_or(|f| !f.is_empty() && f.bytes().all(|b| b.is_ascii_digit()))
        && int_part.len() + frac.map_or(0, str::len) <= 15;
    if ok { t.parse().ok() } else { None }
}

/// Text that looks like a plain number (from CSV files) as a number, keeping codes with
/// leading zeros ("00123") as text.
pub fn number_or_text(s: &str) -> Cell {
    let t = s.trim();
    if t.is_empty() {
        return Value::Null;
    }
    match plain_number(t) {
        Some(_) if !t.contains('.') => t.parse::<i64>().map(int).unwrap_or_else(|_| Value::String(s.to_string())),
        Some(f) => float(f),
        None => Value::String(s.to_string()),
    }
}

/// A cell as plain text, for CSV, clipboard and text search.
pub fn to_text(c: &Cell) -> String {
    match c {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        other => other.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers_and_codes() {
        assert_eq!(number_or_text("42"), int(42));
        assert_eq!(number_or_text("-3.5"), float(-3.5));
        assert_eq!(number_or_text("00123"), text("00123"));
        assert_eq!(number_or_text("0.25"), float(0.25));
        assert_eq!(number_or_text(""), Value::Null);
        assert_eq!(number_or_text("12a"), text("12a"));
        assert_eq!(int(9_007_199_254_740_993), text("9007199254740993"));
        assert_eq!(bytes(&[1, 2]), text("0x0102"));
        assert_eq!(plain_number("482.50"), Some(482.5));
        assert_eq!(plain_number("00123"), None);
        assert_eq!(plain_number("1234567890123456"), None);
    }
}

/// A yes/no cell from a catalog query, however the driver returned it.
pub fn truthy(v: &Cell) -> bool {
    match v {
        serde_json::Value::Bool(b) => *b,
        serde_json::Value::Number(n) => n.as_i64().unwrap_or(0) != 0,
        serde_json::Value::String(s) => matches!(s.to_ascii_lowercase().as_str(), "t" | "true" | "yes" | "y" | "1"),
        _ => false,
    }
}

/// A catalog text cell, None when NULL or empty.
pub fn opt_text(v: &Cell) -> Option<String> {
    match v {
        serde_json::Value::Null => None,
        other => Some(to_text(other)).filter(|s| !s.is_empty()),
    }
}
