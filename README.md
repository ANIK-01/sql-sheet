<img src="docs/logo.svg" alt="SQL Sheet logo" width="96" height="96">

# SQL Sheet

A desktop SQL viewer that shows every table as a spreadsheet and exports it to **CSV** or **XLSX**.

- **Live servers:** MySQL / MariaDB and PostgreSQL. It works with XAMPP, Laragon, WAMP, MAMP, Docker, a remote VPS or a cloud database.
- **Offline files:** SQLite 3 (`.db`, `.sqlite`, `.sqlite3`, `.db3`), `.sql` dump files, `.csv` / `.tsv` and `.xlsx`.
- **`.sql` file viewer:** open a MySQL, PostgreSQL or SQLite dump and see its tables straight away, **without creating a database**.
- **Export:** the current table or query result to CSV or XLSX, or every table into one workbook (one sheet per table). Copy puts the page on the clipboard, ready to paste into Excel or Google Sheets.

![MySQL table in SQL Sheet](docs/screenshot-mysql.png)

## What it is (and isn't)

SQL Sheet is a **client**, like HeidiSQL, DBeaver or DB Browser for SQLite. It connects to a database server that is already running, but it does not install, start or upgrade MySQL or PostgreSQL. Use XAMPP, Laragon or the official installers for that. If you switch server versions, reconnect and keep working.

Supported servers: MySQL 5.6 to 9.x (including MySQL 8's `caching_sha2_password` login), MariaDB 10 and 11, and PostgreSQL 10 and newer.

## Run it

You need [Node.js](https://nodejs.org) 20 or newer.

```bash
git clone https://github.com/<you>/sql-sheet.git
cd sql-sheet
npm install
npm start
```

## Build an installer

```bash
npm run build:win     # Windows installer + portable .exe  -> dist/
npm run build:mac     # macOS .dmg
npm run build:linux   # AppImage + .deb
```

Build each platform on that platform. For example, build the Windows `.exe` on Windows.

## Connecting

| Setup | Host | Port | User | Password |
|---|---|---|---|---|
| XAMPP / Laragon / WAMP MySQL | `127.0.0.1` | `3306` | `root` | empty |
| MAMP MySQL | `127.0.0.1` | `8889` | `root` | `root` |
| PostgreSQL (local) | `127.0.0.1` | `5432` | `postgres` | your password |

Start MySQL in XAMPP or Laragon first, then click **New connection** and pick a preset. Connections are saved, and passwords are encrypted with your operating system's key store when it's available. Right-click a saved server to edit it.

## Using it

- **Big files:** SQLite databases are read straight from disk, so a 5 GB or 50 GB file opens instantly. `.sql`, CSV and XLSX files are read once into a temporary SQLite copy, with a progress bar and **Cancel** (a 4.7 GB dump takes about a minute). After that, any page opens instantly.
- Click a table in the sidebar to open it as a sheet. Click a column header to sort (ascending, descending, off). Type in **Filter rows** to search every column.
- **New query** opens a SQL editor. Press **Ctrl+Enter** to run it, or select part of the text to run only that part.
- Double-click a cell to see its full value (JSON is pretty-printed). Click a cell and press **Ctrl+C** to copy it.
- Drop files onto the window to open them.
- **SQLite files:** changes you make with queries (UPDATE, DELETE...) are saved straight to the file, like in DB Browser for SQLite. Read-only files open read-only.
- **`.sql`, CSV and XLSX files** are never changed. SQL runs on the temporary copy, which is deleted when you close the file or the app.
- Query results show up to 200,000 rows. To get every row of a big table, export the table itself; exports stream, so any size works.

## Project layout

```
src/main/main.js            window, menus, IPC
src/main/preload.js         safe bridge between the window and the main process
src/main/sources/           mysql.js, postgres.js, sqlite.js (better-sqlite3), filetables.js (.sql/.csv/.xlsx), memtable.js
src/main/import.js          streams .sql/CSV/XLSX into a temporary SQLite file
src/main/parsers/sqldump.js reads .sql dumps in pieces, without a database
src/main/export.js          CSV and XLSX writers
src/renderer/               index.html, styles.css, app.js (the interface)
test/                       node --test unit tests
```

Run the tests with `npm test`.

## Limits

- Opening a big `.sql`, CSV or XLSX file needs free disk space about the size of the file (more for `.xlsx`, which is compressed) for the temporary copy. It goes in your temp folder, or next to the file if that drive has more room. The app checks first and tells you if there isn't enough.
- Old `.xls` files (Excel 97–2003) aren't supported. Save them as `.xlsx` first.
- Excel sheets hold up to 1,048,575 rows. Bigger tables are split across several sheets; CSV has no limit.

## License

MIT
