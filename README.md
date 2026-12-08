<img src="docs/logo.svg" alt="SQL Sheet logo" width="96" height="96">

# SQL Sheet

A lightweight desktop SQL viewer that shows every table as a spreadsheet and exports it to **CSV** or **XLSX**. Built with **Tauri 2 + React + Rust**.

- **Live servers:** MySQL / MariaDB and PostgreSQL: local (XAMPP, Laragon, WAMP, MAMP, Docker), remote, or cloud.
- **Remote access:** **SSH tunnel** (password or key file with passphrase) and **SSL/TLS** (prefer, require, verify CA, verify full, custom CA file).
- **Offline files:** SQLite 3 (`.db`, `.sqlite`, `.sqlite3`, `.db3`) read straight from disk, any size.
- **`.sql` dumps, CSV and XLSX:** open without a database. Multi-GB files stream into a temporary copy with a progress bar and Cancel.
- **Sheet view:** sort, filter, paging, resizable columns, database overview, row and column highlight; sidebar search for servers, databases and files, and a table filter in each opened database.
- **Column filters:** a filter icon on every column (contains, equals, >, <, between, empty, NULL …), shown as chips; **Copy SQL** copies the SELECT for what you see.
- **Add row:** a form with one field per column (NULL, default and auto-increment handled) and a live, copyable INSERT preview.
- **Create and delete:** new databases (MySQL, PostgreSQL) and tables (a column designer with a live CREATE TABLE preview); tick rows to delete them, or delete every row matching the filters; empty or delete tables and databases. Every change shows its SQL first, and big deletes ask you to type the name.
- **Import SQL file** into a database (⋯ menu): runs a mysqldump, pg_dump or SQLite dump statement by statement on one connection, with progress and Cancel; triggers, functions and COPY data included. Stops at the first failing statement and says which.
- **Calendar** on date and date-time fields in Add row.
- **SQL editor**, plus **export** of a table, a query result or a whole database (one workbook, or a folder of CSV files).
- **Light / Dark / System** theme.

![MySQL table](docs/screenshot-mysql.png)

| SSH tunnel and SSL | Query on a .sql dump | Dark theme |
|---|---|---|
| ![SSH](docs/screenshot-ssh.png) | ![Query](docs/screenshot-query.png) | ![Dark](docs/screenshot-dark.png) |

## Why v2

| | v1 (Electron) | v2 (Tauri + Rust) |
|---|---|---|
| App size | ~100 MB installer | ~10 MB app, ~5 MB compressed |
| Ships with | Chromium + Node.js | Windows' built-in WebView2 |
| Opening a 4.7 GB `.sql` dump | 54 s, ~450 MB memory | 32 s, ~210 MB memory |
| Remote servers | direct only | direct, SSL/TLS, SSH tunnel |
| Native modules to compile on install | yes | none |

## Install

Download the installer from [Releases](https://github.com/ANIK-01/sql-sheet/releases):

- **Windows:** `SQL Sheet_x.y.z_x64-setup.exe` (or `.msi`)
- **macOS:** `.dmg` · **Linux:** `.AppImage` or `.deb`

The app isn't code-signed yet. On Windows, click **More info → Run anyway**. On macOS, if it says the app is damaged, run `xattr -cr "/Applications/SQL Sheet.app"` once.

**Updates:** SQL Sheet checks for a new version each time it starts and shows **Update now** when one is out. Click the version number at the bottom right to check by hand.

## Develop

### What you need (once)

| | Windows | macOS | Linux |
|---|---|---|---|
| Node.js 20+ | [nodejs.org](https://nodejs.org) | same | same |
| Rust | [rustup.rs](https://rustup.rs) | same | same |
| C/C++ build tools | Visual Studio 2022 (or *Build Tools for Visual Studio*) with the **Desktop development with C++** workload | `xcode-select --install` | `libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libdbus-1-dev build-essential` |
| Web view | WebView2 (built into Windows 10/11) | built in | from the packages above |

If Visual Studio is already installed, open **Visual Studio Installer → Modify** and tick **Desktop development with C++**.

### Run

```bash
npm install
npm run app          # opens the app with live reload
```

### Build installers

```bash
npm run app:build    # src-tauri/target/release/bundle/  (nsis .exe and .msi on Windows)
```

Or push a tag, and GitHub Actions builds Windows, macOS and Linux installers into a draft release:

```bash
git tag v2.0.0
git push origin v2.0.0
```

Write the changes under **What's new** in the draft, then click **Publish**. Once it is published, installed copies show **Update now**.

### In-app updates (one-time setup)

Updates are signed, and the app installs only updates signed with your key.

1. Make the key pair (keep the password):
   ```bash
   npx tauri signer generate -w ~/.tauri/sql-sheet.key                      # macOS / Linux
   npx tauri signer generate -w "$env:USERPROFILE\.tauri\sql-sheet.key"    # Windows PowerShell
   ```
2. Copy the **public key** (`~/.tauri/sql-sheet.key.pub`) into `src-tauri/tauri.conf.json` → `plugins.updater.pubkey`, and commit it.
3. In GitHub → **Settings → Secrets and variables → Actions**, add `TAURI_SIGNING_PRIVATE_KEY` (the content of `~/.tauri/sql-sheet.key`) and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
4. Back up the private key and password. Without them, installed copies can never be updated again.

Before each release, raise `version` in `src-tauri/tauri.conf.json` and `package.json`, then push the tag. The release workflow signs the installers and uploads `latest.json`, which the app reads from the latest published release. Local `npm run app:build` doesn't need the key.

### Test

```bash
npm run typecheck    # TypeScript
npm test             # Rust: drivers, query builder, dump/CSV/XLSX import, export, store
```

Live server tests run only when these variables are set:

```bash
SQLSHEET_TEST_MYSQL="127.0.0.1:3306:root:"           # host:port:user:password
SQLSHEET_TEST_PG="127.0.0.1:5432:postgres:secret"
SQLSHEET_TEST_SSH="host:22:user:password:/path/ed25519_key:passphrase:/path/rsa_key"
```

## How it's built

```
src/                         React front end (TypeScript)
├─ api/                      the ONLY place the UI calls Rust; typed to match the back end
├─ state/store.ts            app state (zustand): data + small setters
├─ features/                 one folder per feature, each with its components and actions.ts
│  ├─ connections/           connection dialog (fields from the driver catalog), SSL, SSH
│  ├─ explorer/              sidebar tree, search, per-database table filter
│  ├─ updates/               update check, Update now bar
│  ├─ edit/                  Add row form
│  ├─ change/                create / delete databases, tables and rows; confirm dialog
│  ├─ grid/                  virtualized sheet, filter, paging, cell viewer
│  ├─ query/                 SQL editor
│  ├─ tabs/                  tables, results and database overviews as tabs
│  ├─ files/                 open files, import progress
│  ├─ export/                CSV / XLSX / copy
│  └─ settings/              theme
├─ shared/                   icons, dialog, toasts, helpers
└─ app/                      toolbar, status bar, layout, shortcuts

src-tauri/src/               Rust back end
├─ core/                     shared contracts and logic, written once
│  ├─ driver.rs              Driver trait: what every database implements
│  ├─ dialect.rs             Dialect trait: quoting, parameters, text cast, LIKE
│  ├─ query.rs               paging, sorting, filtering, counting SQL for every database
│  ├─ memtable.rs            query results in memory, same sort/filter/paging
│  └─ model.rs, value.rs     shared data shapes and cell values
├─ drivers/                  one folder per database
│  ├─ mysql/  postgres/  sqlite/
│  ├─ mod.rs                 registry + catalog the UI builds its forms from
│  └─ config.rs              connection settings (incl. TLS)
├─ net/ssh.rs                SSH tunnel (pure Rust, host key check)
├─ files/                    .sql dump / CSV / XLSX streaming import into temporary SQLite
├─ export/                   CSV and XLSX writers fed by row batches
├─ store/                    saved connections and settings; passwords in the OS keychain
├─ session.rs                what's open right now
├─ services/                 what the app does: connect, browse, query, export
└─ commands/                 thin Tauri commands the UI calls (no logic)
```

**Patterns used:**
- **Strategy:** every database implements `Driver`.
- **Dialect:** only per-database SQL details differ; paging, sorting, filtering and counting live once in `core/query.rs`.
- **Registry / factory:** `drivers/mod.rs` picks the driver and describes it to the UI.
- **Layers:** commands → services → drivers. The UI only talks to `src/api`.
- **Streaming:** imports and exports move rows in batches, so file size doesn't matter.

### Add a new database (for example SQL Server)

1. Create `src-tauri/src/drivers/mssql/` with:
   - `dialect.rs`, implementing `Dialect` (quoting, parameters, text cast)
   - `mod.rs`, implementing `Driver` (connect, databases, tables, columns, fetch, stream, run) and `info()`
2. Register it in `src-tauri/src/drivers/mod.rs`: add `mssql::info()` to `catalog()` and a line in `connect()`.
3. Done. The connection dialog, sidebar, grid, filters, paging, SQL editor, export and SSH tunnel all work with it, because they only use the `Driver` and `Dialect` traits.

## Notes

- Passwords are stored in **Windows Credential Manager** (Keychain on macOS, Secret Service on Linux), never in the settings file.
- Opening a big `.sql`, CSV or XLSX file needs free disk space about the size of the file for the temporary copy. SQL Sheet keeps 5 GB free on the system drive and otherwise uses a hidden `.sql-sheet-temp` folder next to the file. Copies are deleted when you close the file. Leftovers from a crash are removed at the next start.
- Query results show up to 200,000 rows. Export the table itself to get every row.
- Excel sheets hold up to 1,048,575 rows; bigger tables continue on extra sheets. CSV has no limit.

## License

MIT
