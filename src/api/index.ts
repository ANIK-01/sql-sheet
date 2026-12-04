// The only place the UI talks to the Rust back end. Grouped like src-tauri/src/commands.
import { Channel } from '@tauri-apps/api/core';
import { call } from './client';
import type {
  ConnectConfig, DriverInfo, ExportInfo, Page, PageRequest, Progress, QueryInfo, RecentFile,
  SavedConnection, Settings, SourceInfo, TableInfo, Target,
} from './types';

export * from './types';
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
    recent: () => call<RecentFile[]>('recent_files'),
  },

  browse: {
    databases: (sourceId: string) => call<string[]>('list_databases', { sourceId }),
    tables: (sourceId: string, db: string) => call<TableInfo[]>('list_tables', { sourceId, db }),
    page: (target: Target, request: PageRequest) => call<Page>('get_page', { target, request }),
    copyPage: (target: Target, request: PageRequest) => call<string>('copy_page', { target, request }),
  },

  query: {
    run: (sourceId: string, db: string | null, sql: string) => call<QueryInfo>('run_query', { sourceId, db, sql }),
  },

  export: {
    view: (target: Target, view: Pick<PageRequest, 'sort' | 'desc' | 'filter'>, path: string, name: string) =>
      call<ExportInfo>('export_view', { target, view, path, name }),
    database: (sourceId: string, db: string, path: string) => call<ExportInfo>('export_database', { sourceId, db, path }),
  },

  settings: {
    get: () => call<Settings>('get_settings'),
    save: (settings: Settings) => call<Settings>('save_settings', { settings }),
  },
};
