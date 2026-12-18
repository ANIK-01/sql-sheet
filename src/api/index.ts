// The only place the UI talks to the Rust back end. Grouped like src-tauri/src/commands.
import { Channel } from '@tauri-apps/api/core';
import { call } from './client';
import type {
  CellValue, Change, DumpInfo, TableStructure, DumpOptions, DumpProgress, SqlFileInfo, SqlImportResult, ChangeApplied, ChangePreview, Column, ConnectConfig, DriverInfo, ExportInfo, InsertResult, Page, PageRequest, Progress, QueryInfo, RecentFile,
  SavedConnection, Settings, SourceInfo, TableInfo, TableRef, Target,
} from './types';

export * from './types';

/** What an export reads: the grid's filters and sort, or only the ticked rows of one page. */
type ExportView = Pick<PageRequest, 'sort' | 'desc' | 'filter' | 'columnSearch' | 'columnFilters'> & { pick?: { offset: number; limit: number; rows: number[] } };
export { updates } from './updates';
export type { Update } from './updates';

export const api = {
  drivers: () => call<DriverInfo[]>('driver_catalog'),

  connections: {
    list: () => call<SavedConnection[]>('saved_connections'),
    save: (config: ConnectConfig, keepSecrets: boolean) => call<string>('save_connection', { config, keepSecrets }),
    remove: (id: string) => call<void>('delete_connection', { id }),
    test: (config: ConnectConfig, keepSecrets: boolean) => call<string>('test_connection', { config, keepSecrets }),
    open: (savedId: string) => call<SourceInfo>('open_connection', { savedId }),
    close: (sourceId: string) => call<void>('close_source', { sourceId }),
    forgetSshHost: (hostPort: string) => call<void>('forget_ssh_host', { hostPort }),
  },

  files: {
    open: (path: string, importId: string, onProgress: (p: Progress) => void) => {
      const channel = new Channel<Progress>();
      channel.onmessage = onProgress;
      return call<SourceInfo>('open_file', { path, importId, onProgress: channel });
    },
    cancel: (importId: string) => call<void>('cancel_open_file', { importId }),
    /** Size and kind of a .sql file, before running it in a database. */
    inspectSql: (sourceId: string, path: string) => call<SqlFileInfo>('inspect_sql_file', { sourceId, path }),
    /** Runs every statement of a .sql file in a database; cancel(importId) stops it. */
    importSql: (sourceId: string, db: string | null, path: string, importId: string, onProgress: (p: Progress) => void) => {
      const channel = new Channel<Progress>();
      channel.onmessage = onProgress;
      return call<SqlImportResult>('import_sql_file', { sourceId, db, path, importId, onProgress: channel });
    },
    recent: () => call<RecentFile[]>('recent_files'),
    /** Takes a file off Recent files (the file itself stays). */
    forgetRecent: (path: string) => call<RecentFile[]>('forget_recent_file', { path }),
    clearRecent: () => call<RecentFile[]>('clear_recent_files'),
  },

  browse: {
    databases: (sourceId: string) => call<string[]>('list_databases', { sourceId }),
    tables: (sourceId: string, db: string) => call<TableInfo[]>('list_tables', { sourceId, db }),
    page: (target: Target, request: PageRequest) => call<Page>('get_page', { target, request }),
    /** Forgets cached columns and counts, so the next page reads the table fresh. */
    refresh: (sourceId: string) => call<void>('refresh_source', { sourceId }),
    copyPage: (target: Target, request: PageRequest) => call<string>('copy_page', { target, request }),
    /** The view (filters and sort) as SQL to copy. Query results also need the SQL that made them. */
    viewSql: (target: Target, request: PageRequest, query: { sourceId: string; sql: string } | null) =>
      call<string>('view_sql', { target, request, query }),
  },

  change: {
    preview: (sourceId: string, change: Change) => call<ChangePreview>('preview_change', { sourceId, change }),
    apply: (sourceId: string, change: Change) => call<ChangeApplied>('apply_change', { sourceId, change }),
  },

  edit: {
    columns: (sourceId: string, table: TableRef) => call<Column[]>('table_columns', { sourceId, table }),
    insertSql: (sourceId: string, table: TableRef, values: CellValue[]) => call<string>('insert_sql', { sourceId, table, values }),
    insertRow: (sourceId: string, table: TableRef, values: CellValue[]) => call<InsertResult>('insert_row', { sourceId, table, values }),
  },

  structure: {
    get: (sourceId: string, table: TableRef) => call<TableStructure>('table_structure', { sourceId, table }),
    /** CREATE TABLE (or CREATE VIEW) as the database would rebuild it. */
    createSql: (sourceId: string, table: TableRef) => call<string>('table_create_sql', { sourceId, table }),
  },

  query: {
    run: (sourceId: string, db: string | null, sql: string) => call<QueryInfo>('run_query', { sourceId, db, sql }),
  },

  export: {
    view: (target: Target, view: ExportView, path: string, name: string) =>
      call<ExportInfo>('export_view', { target, view, path, name }),
    database: (sourceId: string, db: string, path: string) => call<ExportInfo>('export_database', { sourceId, db, path }),
    /** The rows on view as INSERT statements; a query result is written for its source's database. */
    viewSql: (sourceId: string, target: Target, view: ExportView, path: string, name: string) =>
      call<ExportInfo>('export_view_sql', { sourceId, target, view, path, name }),
    /** How one table is rebuilt in a SQL dump. */
    dumpPreview: (sourceId: string, table: TableRef, drop: boolean) => call<string>('dump_preview', { sourceId, table, drop }),
    /** Writes a .sql dump; files.cancel(jobId) stops it. */
    sqlDump: (sourceId: string, db: string, options: DumpOptions, path: string, jobId: string, onProgress: (p: DumpProgress) => void) => {
      const channel = new Channel<DumpProgress>();
      channel.onmessage = onProgress;
      return call<DumpInfo>('export_sql_dump', { sourceId, db, options, path, jobId, onProgress: channel });
    },
  },

  settings: {
    get: () => call<Settings>('get_settings'),
    save: (settings: Settings) => call<Settings>('save_settings', { settings }),
  },
};
