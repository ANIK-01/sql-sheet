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

/// Text that looks like a plain number (from CSV files or DECIMAL columns) as a number,
/// keeping codes with leading zeros ("00123") as text.
pub fn number_or_text(s: &str) -> Cell {
    let t = s.trim();
    if t.is_empty() {
        return Value::Null;
    }
    let digits = t.trim_start_matches('-');
    let looks_numeric = !digits.is_empty()
        && digits.chars().all(|c| c.is_ascii_digit() || c == '.')
        && digits.matches('.').count() <= 1
        && !digits.starts_with('.')
        && !digits.ends_with('.')
        && !(digits.len() > 1 && digits.starts_with('0') && !digits.starts_with("0."));
    if looks_numeric && digits.replace('.', "").len() <= 15 {
        if !t.contains('.') {
            if let Ok(i) = t.parse::<i64>() {
                return int(i);
            }
        } else if let Ok(f) = t.parse::<f64>() {
            return float(f);
        }
    }
    Value::String(s.to_string())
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
    }
}
