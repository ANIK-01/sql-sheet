//! Streaming reader for .sql dumps from MySQL/MariaDB (mysqldump), PostgreSQL (pg_dump) and
//! SQLite (.dump). Reads bytes in pieces, so files of any size work; all SQL syntax
//! characters are ASCII, so scanning bytes is safe for UTF-8 text.
//!
//! Understands CREATE TABLE (column names and types), INSERT / REPLACE ... VALUES (...),(...)
//! and COPY ... FROM stdin blocks. Everything else (SET, LOCK, ALTER, indexes, functions)
//! is skipped.

use super::{writer::TableWriter, Job};
use crate::core::{value, Cell, Row};
use crate::error::AppResult;
use memchr::{memchr, memchr2, memmem};
use std::io::Read;
use std::path::Path;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DumpDialect {
    MySql,
    Postgres,
    Sqlite,
}

impl DumpDialect {
    pub fn label(self) -> &'static str {
        match self {
            DumpDialect::MySql => "MySQL",
            DumpDialect::Postgres => "PostgreSQL",
            DumpDialect::Sqlite => "SQLite",
        }
    }
}

pub fn detect(head: &[u8]) -> DumpDialect {
    let text = String::from_utf8_lossy(head);
    let lower = text.to_lowercase();
    if lower.contains("pg_dump") || lower.contains("postgresql database dump") || lower.contains("set search_path")
        || text.lines().any(|l| l.starts_with("COPY "))
    {
        return DumpDialect::Postgres;
    }
    if lower.contains("engine=") || text.contains("/*!") || text.contains('`') || lower.contains("mysql dump")
        || lower.contains("mariadb dump") || lower.contains("auto_increment")
    {
        return DumpDialect::MySql;
    }
    DumpDialect::Sqlite
}

/// What the reader found, in order.
pub trait DumpSink {
    fn table(&mut self, name: &str, columns: Vec<String>, types: Vec<String>) -> AppResult<()>;
    fn rows(&mut self, name: &str, columns: Option<Vec<String>>, rows: Vec<Row>) -> AppResult<()>;
    /// Sees each whole statement first. Returning true takes it as it is (running a file
    /// against a database); false lets the reader parse it (CREATE, INSERT, COPY).
    fn raw(&mut self, _statement: &[u8]) -> AppResult<bool> {
        Ok(false)
    }
}

// ---------- small parsing helpers ----------

/// True while `stmt` is a CREATE TRIGGER whose BEGIN has not reached its END yet.
fn inside_trigger_body(stmt: &[u8]) -> bool {
    let text = String::from_utf8_lossy(&stmt[..stmt.len().min(400)]).to_ascii_uppercase();
    let mut words = text.split_whitespace();
    if words.next() != Some("CREATE") {
        return false;
    }
    let second = words.next().unwrap_or("");
    let is_trigger = second == "TRIGGER" || ((second == "TEMP" || second == "TEMPORARY") && words.next() == Some("TRIGGER"));
    if !is_trigger {
        return false;
    }
    let all = String::from_utf8_lossy(stmt).to_ascii_uppercase();
    let has_begin = all.split(|c: char| !c.is_ascii_alphanumeric() && c != '_').any(|w| w == "BEGIN");
    let ends = all.trim_end().rsplit(|c: char| !c.is_ascii_alphanumeric() && c != '_').next() == Some("END");
    has_begin && !ends
}

fn is_ws(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\n' | b'\r' | 0x0b | 0x0c)
}

fn is_ident(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_' || b == b'$' || b >= 0x80
}

/// Index just after the closing quote that matches the one at `i`.
fn skip_quoted(s: &[u8], mut i: usize, backslash: bool) -> usize {
    let q = s[i];
    i += 1;
    while i < s.len() {
        let c = s[i];
        if backslash && c == b'\\' {
            i += 2;
            continue;
        }
        if c == q {
            if s.get(i + 1) == Some(&q) {
                i += 2;
                continue;
            }
            return i + 1;
        }
        i += 1;
    }
    s.len()
}

fn unquote_ident(s: &str) -> String {
    let t = s.trim();
    let b = t.as_bytes();
    if b.len() >= 2 {
        let (f, l) = (b[0], b[b.len() - 1]);
        let inner = &t[1..t.len() - 1];
        match (f, l) {
            (b'`', b'`') => return inner.replace("``", "`"),
            (b'"', b'"') => return inner.replace("\"\"", "\""),
            (b'[', b']') => return inner.to_string(),
            _ => {}
        }
    }
    t.to_string()
}

/// "a.b", `a`.`b`, "public"."t" -> parts, respecting quotes.
fn split_qualified(name: &str) -> Vec<String> {
    let (mut parts, mut cur, mut q): (Vec<String>, String, Option<char>) = (vec![], String::new(), None);
    for ch in name.chars() {
        if let Some(qc) = q {
            cur.push(ch);
            if ch == qc {
                q = None;
            }
            continue;
        }
        match ch {
            '`' | '"' => {
                q = Some(ch);
                cur.push(ch);
            }
            '[' => {
                q = Some(']');
                cur.push(ch);
            }
            '.' => parts.push(std::mem::take(&mut cur)),
            _ => cur.push(ch),
        }
    }
    parts.push(cur);
    parts.iter().map(|p| unquote_ident(p)).collect()
}

/// Table key without the default schema: public.users -> users, sales.deals stays.
fn table_key(raw: &str) -> String {
    let mut parts = split_qualified(raw.trim());
    if parts.len() > 1 && (parts[0] == "public" || parts[0] == "main") {
        parts.remove(0);
    }
    parts.join(".")
}

/// Reads a possibly qualified, possibly quoted name starting at `i`.
fn read_name(s: &[u8], mut i: usize) -> (String, usize) {
    while i < s.len() && is_ws(s[i]) {
        i += 1;
    }
    let start = i;
    loop {
        match s.get(i) {
            Some(b'`') | Some(b'"') => i = skip_quoted(s, i, false),
            Some(b'[') => i = memchr(b']', &s[i..]).map(|k| i + k + 1).unwrap_or(s.len()),
            _ => {
                while i < s.len() && is_ident(s[i]) {
                    i += 1;
                }
            }
        }
        if s.get(i) == Some(&b'.') {
            i += 1;
            continue;
        }
        break;
    }
    (String::from_utf8_lossy(&s[start..i]).into_owned(), i)
}

/// Next bare word (letters/underscore) after whitespace, upper-cased.
fn next_word(s: &[u8], mut i: usize) -> (String, usize) {
    while i < s.len() && is_ws(s[i]) {
        i += 1;
    }
    let start = i;
    while i < s.len() && (s[i].is_ascii_alphabetic() || s[i] == b'_') {
        i += 1;
    }
    (String::from_utf8_lossy(&s[start..i]).to_ascii_uppercase(), i)
}

/// Splits by commas at bracket depth 0, outside quotes.
fn split_top_level(s: &[u8], backslash: bool) -> Vec<&[u8]> {
    let (mut out, mut depth, mut cur, mut i) = (vec![], 0i32, 0usize, 0usize);
    while i < s.len() {
        match s[i] {
            b'\'' => {
                i = skip_quoted(s, i, backslash);
                continue;
            }
            b'"' | b'`' => {
                i = skip_quoted(s, i, false);
                continue;
            }
            b'(' => depth += 1,
            b')' => depth -= 1,
            b',' if depth == 0 => {
                out.push(&s[cur..i]);
                cur = i + 1;
            }
            _ => {}
        }
        i += 1;
    }
    out.push(&s[cur..]);
    out
}

const CONSTRAINT_WORDS: [&str; 11] =
    ["PRIMARY", "KEY", "UNIQUE", "CONSTRAINT", "INDEX", "FOREIGN", "CHECK", "FULLTEXT", "SPATIAL", "EXCLUDE", "PERIOD"];

/// CREATE TABLE name (...) -> name, column names, column types.
fn parse_create(stmt: &[u8], backslash: bool) -> Option<(String, Vec<String>, Vec<String>)> {
    let (w, mut i) = next_word(stmt, 0);
    if w != "CREATE" {
        return None;
    }
    loop {
        let (w, j) = next_word(stmt, i);
        match w.as_str() {
            "GLOBAL" | "LOCAL" | "TEMPORARY" | "TEMP" | "UNLOGGED" => i = j,
            "TABLE" => {
                i = j;
                break;
            }
            _ => return None,
        }
    }
    let (w, j) = next_word(stmt, i);
    if w == "IF" {
        let (_, j2) = next_word(stmt, j); // NOT
        let (_, j3) = next_word(stmt, j2); // EXISTS
        i = j3;
    }
    let (name, end) = read_name(stmt, i);
    let open = end + memchr(b'(', &stmt[end..])?;
    let mut depth = 0;
    let mut close = None;
    let mut k = open;
    while k < stmt.len() {
        match stmt[k] {
            b'\'' => {
                k = skip_quoted(stmt, k, backslash);
                continue;
            }
            b'"' | b'`' => {
                k = skip_quoted(stmt, k, false);
                continue;
            }
            b'(' => depth += 1,
            b')' => {
                depth -= 1;
                if depth == 0 {
                    close = Some(k);
                    break;
                }
            }
            _ => {}
        }
        k += 1;
    }
    let (mut columns, mut types) = (vec![], vec![]);
    for item in split_top_level(&stmt[open + 1..close?], backslash) {
        let (first, _) = next_word(item, 0);
        let trimmed = String::from_utf8_lossy(item);
        if trimmed.trim().is_empty() || CONSTRAINT_WORDS.contains(&first.as_str()) && !trimmed.trim_start().starts_with(['"', '`']) {
            continue;
        }
        let (col, after) = read_name(item, 0);
        if col.is_empty() {
            continue;
        }
        columns.push(unquote_ident(&col));
        // type: first word plus an attached (...) e.g. int(11), decimal(10,2)
        let rest = &item[after..];
        let mut a = 0;
        while a < rest.len() && is_ws(rest[a]) {
            a += 1;
        }
        let mut b = a;
        while b < rest.len() && (rest[b].is_ascii_alphanumeric() || rest[b] == b'_') {
            b += 1;
        }
        if rest.get(b) == Some(&b'(') {
            b = memchr(b')', &rest[b..]).map(|x| b + x + 1).unwrap_or(rest.len());
        }
        types.push(String::from_utf8_lossy(&rest[a..b]).into_owned());
    }
    Some((table_key(&name), columns, types))
}

fn unescape(body: &[u8], backslash: bool) -> String {
    let mut out = Vec::with_capacity(body.len());
    let mut i = 0;
    while i < body.len() {
        let c = body[i];
        if c == b'\'' && body.get(i + 1) == Some(&b'\'') {
            out.push(b'\'');
            i += 2;
            continue;
        }
        if backslash && c == b'\\' && i + 1 < body.len() {
            let n = body[i + 1];
            out.push(match n {
                b'n' => b'\n',
                b'r' => b'\r',
                b't' => b'\t',
                b'0' => 0,
                b'b' => 8,
                b'Z' => 0x1a,
                other => other,
            });
            i += 2;
            continue;
        }
        out.push(c);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// One literal from a VALUES tuple.
fn parse_value(raw: &[u8], dialect: DumpDialect) -> Cell {
    let mut v = raw;
    while v.first().is_some_and(|b| is_ws(*b)) {
        v = &v[1..];
    }
    while v.last().is_some_and(|b| is_ws(*b)) {
        v = &v[..v.len() - 1];
    }
    if v.is_empty() {
        return value::null();
    }
    // Postgres casts: 'x'::text, 1::integer
    if dialect == DumpDialect::Postgres {
        if v[0] == b'\'' {
            let end = skip_quoted(v, 0, false);
            if v[end..].starts_with(b"::") {
                v = &v[..end];
            }
        } else if let Some(k) = memmem::find(v, b"::") {
            v = &v[..k];
        }
    }
    let upper = String::from_utf8_lossy(v).to_ascii_uppercase();
    match upper.as_str() {
        "NULL" => return value::null(),
        "TRUE" => return if dialect == DumpDialect::MySql { value::int(1) } else { value::boolean(true) },
        "FALSE" => return if dialect == DumpDialect::MySql { value::int(0) } else { value::boolean(false) },
        _ => {}
    }
    // strings: 'x', E'x', N'x', _utf8mb4'x'
    if let Some(q) = memchr(b'\'', v) {
        let prefix = &v[..q];
        if prefix.len() <= 20 && prefix.iter().all(|b| b.is_ascii_alphanumeric() || *b == b'_') && v.last() == Some(&b'\'') && v.len() >= q + 2 {
            if prefix.eq_ignore_ascii_case(b"X") {
                return value::text(format!("0x{}", String::from_utf8_lossy(&v[q + 1..v.len() - 1]).to_ascii_uppercase()));
            }
            let bs = dialect == DumpDialect::MySql || prefix.eq_ignore_ascii_case(b"E");
            return value::text(unescape(&v[q + 1..v.len() - 1], bs));
        }
    }
    let s = String::from_utf8_lossy(v);
    let digits = s.strip_prefix('-').unwrap_or(&s);
    if !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()) {
        return s.parse::<i64>().map(value::int).unwrap_or_else(|_| value::text(s.into_owned()));
    }
    if let Ok(f) = s.parse::<f64>() {
        if s.bytes().all(|b| b.is_ascii_digit() || matches!(b, b'.' | b'-' | b'+' | b'e' | b'E')) {
            return value::float(f);
        }
    }
    value::text(s.into_owned()) // function call or expression: keep as text
}

type Insert = (String, Option<Vec<String>>, Vec<Row>);

/// INSERT [IGNORE] INTO t [(cols)] VALUES (...),(...)
fn parse_insert(stmt: &[u8], dialect: DumpDialect) -> Option<Insert> {
    let backslash = dialect == DumpDialect::MySql;
    let (w, mut i) = next_word(stmt, 0);
    if w != "INSERT" && w != "REPLACE" {
        return None;
    }
    loop {
        let (w, j) = next_word(stmt, i);
        match w.as_str() {
            "LOW_PRIORITY" | "DELAYED" | "HIGH_PRIORITY" | "IGNORE" => i = j,
            "OR" => i = next_word(stmt, j).1,
            "INTO" => {
                i = j;
                break;
            }
            _ => return None,
        }
    }
    let (name, mut i) = read_name(stmt, i);
    while i < stmt.len() && is_ws(stmt[i]) {
        i += 1;
    }
    let mut columns = None;
    if stmt.get(i) == Some(&b'(') {
        let close = i + memchr(b')', &stmt[i..])?;
        let list = String::from_utf8_lossy(&stmt[i + 1..close]);
        columns = Some(list.split(',').map(unquote_ident).collect::<Vec<_>>());
        i = close + 1;
    }
    let (w, j) = next_word(stmt, i);
    if w != "VALUES" && w != "VALUE" {
        return None; // INSERT ... SELECT: not data we can read
    }
    i = j;
    let s = stmt;
    let mut rows = Vec::new();
    while i < s.len() {
        while i < s.len() && s[i] != b'(' {
            if s[i].is_ascii_alphabetic() {
                i = s.len(); // ON DUPLICATE KEY / RETURNING ...
                break;
            }
            i += 1;
        }
        if i >= s.len() {
            break;
        }
        let (mut depth, mut start, mut j) = (0i32, i + 1, i);
        let mut vals = Vec::new();
        while j < s.len() {
            match s[j] {
                b'\'' => {
                    let e_string = dialect == DumpDialect::Postgres && j > 0 && matches!(s[j - 1], b'E' | b'e');
                    j = skip_quoted(s, j, backslash || e_string);
                    continue;
                }
                b'"' | b'`' => {
                    j = skip_quoted(s, j, false);
                    continue;
                }
                b'(' => {
                    depth += 1;
                    if depth == 1 {
                        start = j + 1;
                    }
                }
                b')' => {
                    depth -= 1;
                    if depth == 0 {
                        vals.push(&s[start..j]);
                        break;
                    }
                }
                b',' if depth == 1 => {
                    vals.push(&s[start..j]);
                    start = j + 1;
                }
                _ => {}
            }
            j += 1;
        }
        rows.push(vals.into_iter().map(|v| parse_value(v, dialect)).collect());
        i = j + 1;
    }
    Some((table_key(&name), columns, rows))
}

fn copy_value(v: &[u8]) -> Cell {
    if v == b"\\N" {
        return value::null();
    }
    let text = if memchr(b'\\', v).is_none() {
        String::from_utf8_lossy(v).into_owned()
    } else {
        let mut out = Vec::with_capacity(v.len());
        let mut i = 0;
        while i < v.len() {
            if v[i] == b'\\' && i + 1 < v.len() {
                out.push(match v[i + 1] {
                    b'n' => b'\n',
                    b'r' => b'\r',
                    b't' => b'\t',
                    b'b' => 8,
                    b'f' => 12,
                    b'v' => 11,
                    o => o,
                });
                i += 2;
            } else {
                out.push(v[i]);
                i += 1;
            }
        }
        String::from_utf8_lossy(&out).into_owned()
    };
    value::number_or_text(&text)
}

// ---------- the streaming statement splitter ----------

#[derive(PartialEq)]
enum Mode {
    Sql,
    CopySkipLine,
    Copy,
}

pub struct DumpReader<'s> {
    sink: &'s mut dyn DumpSink,
    pub dialect: Option<DumpDialect>,
    buf: Vec<u8>,
    pos: usize,
    start: Option<usize>,
    quote: Option<u8>,
    quote_bs: bool,
    dollar: Option<Vec<u8>>,
    mode: Mode,
    copy: Option<(String, Option<Vec<String>>)>,
    copy_rows: Vec<Row>,
    pub statements: u64,
    pub skipped: u64,
    /// Rows handed to the sink so far (for progress).
    pub rows_seen: u64,
    ended: bool,
    first: bool,
    /// What ends a statement: ";" unless a MySQL `DELIMITER` line changed it.
    delim: Vec<u8>,
    /// Running the file as it is: keep MySQL /*! version comments, keep COPY table names whole.
    exec: bool,
}

const LOOKAHEAD: usize = 64;

impl<'s> DumpReader<'s> {
    pub fn new(sink: &'s mut dyn DumpSink, dialect: Option<DumpDialect>) -> Self {
        DumpReader {
            sink,
            dialect,
            buf: Vec::new(),
            pos: 0,
            start: None,
            quote: None,
            quote_bs: false,
            dollar: None,
            mode: Mode::Sql,
            copy: None,
            copy_rows: Vec::new(),
            statements: 0,
            skipped: 0,
            rows_seen: 0,
            ended: false,
            first: true,
            delim: b";".to_vec(),
            exec: false,
        }
    }

    /// For running the file against a database rather than reading its data.
    pub fn executing(mut self) -> Self {
        self.exec = true;
        self
    }

    pub fn push(&mut self, mut chunk: &[u8]) -> AppResult<()> {
        if self.first {
            if chunk.starts_with(&[0xEF, 0xBB, 0xBF]) {
                chunk = &chunk[3..];
            }
            if !chunk.is_empty() {
                self.first = false;
            }
        }
        self.buf.extend_from_slice(chunk);
        if self.dialect.is_none() {
            if self.buf.len() < 200_000 {
                return Ok(()); // wait for enough text to tell the dialect
            }
            self.dialect = Some(detect(&self.buf[..200_000]));
        }
        self.run()
    }

    pub fn finish(&mut self) -> AppResult<()> {
        self.ended = true;
        if self.dialect.is_none() {
            self.dialect = Some(detect(&self.buf[..self.buf.len().min(200_000)]));
        }
        self.run()?;
        if let Some(st) = self.start.take() {
            let tail = self.buf[st..].to_vec();
            self.statement(&tail)?;
        }
        self.flush_copy()
    }

    fn run(&mut self) -> AppResult<()> {
        let n = self.buf.len();
        let limit = if self.ended { n } else { n.saturating_sub(LOOKAHEAD) };
        let dialect = self.dialect.unwrap_or(DumpDialect::Sqlite);
        let bs = dialect == DumpDialect::MySql;
        let pg = dialect == DumpDialect::Postgres;
        let mut i = self.pos;

        while i < limit {
            if self.mode != Mode::Sql {
                let Some(k) = memchr(b'\n', &self.buf[i..]) else {
                    if self.ended {
                        i = n;
                    }
                    break;
                };
                let nl = i + k;
                if self.mode == Mode::CopySkipLine {
                    self.mode = Mode::Copy;
                    i = nl + 1;
                    continue;
                }
                let mut line = &self.buf[i..nl];
                if line.last() == Some(&b'\r') {
                    line = &line[..line.len() - 1];
                }
                i = nl + 1;
                if line == b"\\." {
                    self.flush_copy()?;
                    self.mode = Mode::Sql;
                    self.copy = None;
                    continue;
                }
                let row: Row = line.split(|b| *b == b'\t').map(copy_value).collect();
                self.copy_rows.push(row);
                if self.copy_rows.len() >= 5000 {
                    self.flush_copy()?;
                }
                continue;
            }

            if let Some(q) = self.quote {
                let found = if self.quote_bs { memchr2(q, b'\\', &self.buf[i..]) } else { memchr(q, &self.buf[i..]) };
                let Some(k) = found else {
                    i = limit;
                    break;
                };
                let j = i + k;
                if j + 1 >= limit && !self.ended {
                    i = j;
                    break;
                }
                if self.buf[j] == b'\\' {
                    i = j + 2;
                    continue;
                }
                if self.buf.get(j + 1) == Some(&q) {
                    i = j + 2;
                    continue;
                }
                self.quote = None;
                i = j + 1;
                continue;
            }

            if let Some(tag) = &self.dollar {
                match memmem::find(&self.buf[i..], tag) {
                    Some(k) => {
                        i += k + tag.len();
                        self.dollar = None;
                        continue;
                    }
                    None => {
                        i = limit.saturating_sub(tag.len()).max(i);
                        break;
                    }
                }
            }

            if self.start.is_none() {
                let c = self.buf[i];
                if is_ws(c) || (c == b';' && self.delim == b";") {
                    i += 1;
                    continue;
                }
                if self.delim != b";" && self.buf[i..].starts_with(&self.delim) {
                    i += self.delim.len();
                    continue;
                }
                // a line the client reads, not the server: psql's \connect, \restrict …, or
                // mysql's DELIMITER, which changes what ends a statement
                let at_delimiter = bs && self.buf.len() >= i + 10 && self.buf[i..i + 10].eq_ignore_ascii_case(b"DELIMITER ");
                if c == b'\\' || at_delimiter {
                    let Some(k) = memchr(b'\n', &self.buf[i..]) else {
                        if self.ended {
                            i = n;
                        }
                        break;
                    };
                    if at_delimiter {
                        let line = String::from_utf8_lossy(&self.buf[i + 10..i + k]).trim().to_string();
                        if let Some(d) = line.split_whitespace().next() {
                            self.delim = d.as_bytes().to_vec();
                        }
                    }
                    i += k + 1;
                    continue;
                }
                let next = self.buf.get(i + 1).copied();
                if (c == b'-' && next == Some(b'-')) || (c == b'#' && bs) {
                    match memchr(b'\n', &self.buf[i..]) {
                        Some(k) => {
                            i += k + 1;
                            continue;
                        }
                        None => {
                            if self.ended {
                                i = n;
                            }
                            break;
                        }
                    }
                }
                // MySQL runs /*!40101 … */ as SQL: keep it when running the file
                if c == b'/' && next == Some(b'*') && !(self.exec && self.buf.get(i + 2) == Some(&b'!')) {
                    match memmem::find(&self.buf[i + 2..], b"*/") {
                        Some(k) => {
                            i += 2 + k + 2;
                            continue;
                        }
                        None => {
                            if self.ended {
                                i = n;
                            }
                            break;
                        }
                    }
                }
                self.start = Some(i);
            }

            // jump to the next character that matters inside a statement
            let d0 = self.delim[0];
            let Some(k) = self.buf[i..limit].iter().position(|b| matches!(b, b'\'' | b'"' | b'`' | b';' | b'-' | b'/' | b'$' | b'#') || *b == d0) else {
                i = limit;
                break;
            };
            i += k;
            let c = self.buf[i];
            if self.delim != b";" && self.buf[i..].starts_with(&self.delim) {
                // a custom DELIMITER ends the statement
                let st = self.start.take().unwrap_or(i);
                let stmt = self.buf[st..i].to_vec();
                i += self.delim.len();
                self.statement(&stmt)?;
                continue;
            }
            match c {
                b'\'' => {
                    self.quote = Some(b'\'');
                    let prev = if i > 0 { self.buf[i - 1] } else { b' ' };
                    let prev2 = if i > 1 { self.buf[i - 2] } else { b' ' };
                    self.quote_bs = bs || (pg && matches!(prev, b'E' | b'e') && !is_ident(prev2));
                    i += 1;
                }
                b'"' | b'`' => {
                    self.quote = Some(c);
                    self.quote_bs = false;
                    i += 1;
                }
                b'-' => {
                    if self.buf.get(i + 1) == Some(&b'-') {
                        match memchr(b'\n', &self.buf[i..]) {
                            Some(k) => i += k + 1,
                            None => {
                                if self.ended {
                                    i = n;
                                }
                                break;
                            }
                        }
                    } else {
                        i += 1;
                    }
                }
                b'/' => {
                    if self.buf.get(i + 1) == Some(&b'*') {
                        match memmem::find(&self.buf[i + 2..], b"*/") {
                            Some(k) => i += 2 + k + 2,
                            None => {
                                if self.ended {
                                    i = n;
                                }
                                break;
                            }
                        }
                    } else {
                        i += 1;
                    }
                }
                b'$' => {
                    if pg {
                        let end = (i + LOOKAHEAD).min(n);
                        let mut k = i + 1;
                        while k < end && (self.buf[k].is_ascii_alphabetic() || self.buf[k] == b'_') {
                            k += 1;
                        }
                        if k < end && self.buf[k] == b'$' {
                            self.dollar = Some(self.buf[i..=k].to_vec());
                            i = k + 1;
                            continue;
                        }
                    }
                    i += 1;
                }
                b'#' => i += 1,
                b';' if self.delim != b";" => i += 1,
                _ if c != b';' => i += 1,
                // SQLite triggers have ';' inside BEGIN … END and no DELIMITER: keep going to END;
                b';' if !bs && !pg && self.start.is_some_and(|st| inside_trigger_body(&self.buf[st..i])) => i += 1,
                _ => {
                    // ';' ends the statement
                    let st = self.start.take().unwrap_or(i);
                    let stmt = self.buf[st..i].to_vec();
                    i += 1;
                    self.statement(&stmt)?;
                    if self.mode != Mode::Sql {
                        continue;
                    }
                }
            }
        }

        // drop text that has been fully read
        let keep = self.start.map(|s| s.min(i)).unwrap_or(i);
        if keep > (1 << 20) || (keep == self.buf.len() && keep > 0) {
            self.buf.drain(..keep);
            i -= keep;
            if let Some(s) = self.start.as_mut() {
                *s -= keep;
            }
        }
        self.pos = i;
        Ok(())
    }

    fn statement(&mut self, stmt: &[u8]) -> AppResult<()> {
        let trimmed = {
            let mut s = stmt;
            while s.first().is_some_and(|b| is_ws(*b)) {
                s = &s[1..];
            }
            s
        };
        if trimmed.is_empty() {
            return Ok(());
        }
        self.statements += 1;
        if self.sink.raw(trimmed)? {
            return Ok(());
        }
        let dialect = self.dialect.unwrap_or(DumpDialect::Sqlite);
        let (head, _) = next_word(trimmed, 0);
        match head.as_str() {
            "CREATE" => match parse_create(trimmed, dialect == DumpDialect::MySql) {
                Some((name, cols, types)) => self.sink.table(&name, cols, types)?,
                None => self.skipped += 1,
            },
            "INSERT" | "REPLACE" => match parse_insert(trimmed, dialect) {
                Some((name, cols, rows)) if !rows.is_empty() => {
                    self.rows_seen += rows.len() as u64;
                    self.sink.rows(&name, cols, rows)?
                }
                Some(_) => {}
                None => self.skipped += 1,
            },
            "COPY" => {
                // COPY name (a, b) FROM stdin
                let (name, end) = read_name(trimmed, 4);
                let rest = String::from_utf8_lossy(&trimmed[end..]).into_owned();
                let upper = rest.to_ascii_uppercase();
                if !upper.contains("FROM STDIN") {
                    self.skipped += 1;
                    return Ok(());
                }
                let cols = rest.trim_start().strip_prefix('(').and_then(|r| r.split_once(')')).map(|(list, _)| list.split(',').map(unquote_ident).collect());
                // running the file keeps the name as written (pg_dump empties search_path)
                let key = if self.exec { String::from_utf8_lossy(&trimmed[4..end]).trim().to_string() } else { table_key(&name) };
                self.copy = Some((key, cols));
                self.mode = Mode::CopySkipLine;
            }
            _ => self.skipped += 1,
        }
        Ok(())
    }

    fn flush_copy(&mut self) -> AppResult<()> {
        if let Some((name, cols)) = &self.copy {
            if !self.copy_rows.is_empty() {
                let rows = std::mem::take(&mut self.copy_rows);
                self.rows_seen += rows.len() as u64;
                self.sink.rows(name, cols.clone(), rows)?;
            }
        }
        Ok(())
    }
}

/// Writes what the reader finds into the temporary SQLite file, skipping SQLite's own tables.
struct ToSqlite<'w> {
    w: &'w mut TableWriter,
}

impl DumpSink for ToSqlite<'_> {
    fn table(&mut self, name: &str, columns: Vec<String>, types: Vec<String>) -> AppResult<()> {
        if name.starts_with("sqlite_") {
            return Ok(());
        }
        self.w.ensure(name, &columns, &types)
    }
    fn rows(&mut self, name: &str, columns: Option<Vec<String>>, rows: Vec<Row>) -> AppResult<()> {
        if name.starts_with("sqlite_") {
            return Ok(());
        }
        self.w.insert(name, columns.as_deref(), rows)
    }
}

pub fn import(path: &Path, copy: &Path, job: &mut Job) -> AppResult<(String, String)> {
    let mut file = std::fs::File::open(path)?;
    let mut writer = TableWriter::create(copy)?;
    let (dialect, statements) = {
        let mut sink = ToSqlite { w: &mut writer };
        let mut reader = DumpReader::new(&mut sink, None);
        let mut buf = vec![0u8; 4 << 20];
        let mut read = 0u64;
        loop {
            let n = file.read(&mut buf)?;
            if n == 0 {
                break;
            }
            read += n as u64;
            reader.push(&buf[..n])?;
            job.tick(read, reader.rows_seen)?;
        }
        reader.finish()?;
        (reader.dialect.unwrap_or(DumpDialect::Sqlite), reader.statements)
    };
    let (tables, rows) = (writer.table_count(), writer.total_rows);
    writer.finish()?;
    job.done(rows);
    Ok((
        format!(".sql file · {} dump", dialect.label()),
        format!("{tables} table(s), {rows} row(s), {statements} statement(s) read"),
    ))
}

/// Reads a whole dump held in memory into tables. Used by tests and small files.
pub fn parse_all(text: &[u8]) -> (DumpDialect, Vec<(String, Vec<String>, Vec<Row>)>) {
    #[derive(Default)]
    struct Collect {
        tables: Vec<(String, Vec<String>, Vec<Row>)>,
    }
    impl Collect {
        fn get(&mut self, name: &str) -> &mut (String, Vec<String>, Vec<Row>) {
            if let Some(i) = self.tables.iter().position(|t| t.0 == name) {
                return &mut self.tables[i];
            }
            self.tables.push((name.to_string(), vec![], vec![]));
            self.tables.last_mut().unwrap()
        }
    }
    impl DumpSink for Collect {
        fn table(&mut self, name: &str, columns: Vec<String>, _types: Vec<String>) -> AppResult<()> {
            let t = self.get(name);
            if t.1.is_empty() {
                t.1 = columns;
            }
            Ok(())
        }
        fn rows(&mut self, name: &str, columns: Option<Vec<String>>, rows: Vec<Row>) -> AppResult<()> {
            let t = self.get(name);
            match columns {
                Some(cols) => {
                    if t.1.is_empty() {
                        t.1 = cols.clone();
                    }
                    let map: Vec<usize> = cols
                        .iter()
                        .map(|c| match t.1.iter().position(|x| x == c) {
                            Some(p) => p,
                            None => {
                                t.1.push(c.clone());
                                t.1.len() - 1
                            }
                        })
                        .collect();
                    for r in rows {
                        let mut full = vec![value::null(); t.1.len()];
                        for (k, v) in map.iter().zip(r) {
                            full[*k] = v;
                        }
                        t.2.push(full);
                    }
                }
                None => t.2.extend(rows),
            }
            Ok(())
        }
    }
    let mut c = Collect::default();
    let dialect;
    {
        let mut r = DumpReader::new(&mut c, None);
        r.push(text).unwrap();
        r.finish().unwrap();
        dialect = r.dialect.unwrap_or(DumpDialect::Sqlite);
    }
    (dialect, c.tables)
}
