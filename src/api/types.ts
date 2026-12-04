// Shapes sent by the Rust back end (src-tauri/src). Field names match its camelCase JSON.

export type Cell = string | number | boolean | null;
export type Row = Cell[];

export interface DriverInfo {
  id: string;
  label: string;
  kind: 'server' | 'file';
  defaultPort: number;
  defaultUser: string;
  supportsSsh: boolean;
  supportsTls: boolean;
  fileExtensions: string[];
}

export interface TlsConfig {
  /** disable | prefer | require | verify-ca | verify-full */
  mode: string;
  caFile: string;
}

export interface SshConfig {
  enabled: boolean;
  host: string;
  port: number;
  user: string;
  /** password | key */
  auth: string;
  password: string;
  keyFile: string;
  passphrase: string;
}

export interface ConnectConfig {
  id: string;
  name: string;
  driver: string;
  host: string;
  port: number;
  user: string;
  password: string;
  database: string;
  file: string;
  showSystem: boolean;
  tls: TlsConfig;
  ssh: SshConfig;
}

export interface SavedConnection extends ConnectConfig {
  hasPassword: boolean;
  hasSshSecret: boolean;
}

export interface SourceInfo {
  id: string;
  label: string;
  kind: 'server' | 'file';
  driver: string;
  version: string;
  flat: boolean;
  file: string | null;
  savedId: string | null;
  note: string;
  temporaryCopy: boolean;
  viaSsh: boolean;
}

export interface TableRef {
  db: string | null;
  schema: string | null;
  name: string;
}

export interface TableInfo {
  label: string;
  table: TableRef;
  rows: number | null;
  approx: boolean;
  kind: 'table' | 'view';
}

export type FilterOp =
  | 'contains' | 'notContains' | 'startsWith' | 'endsWith'
  | 'equals' | 'notEquals' | 'gt' | 'gte' | 'lt' | 'lte' | 'between'
  | 'empty' | 'notEmpty' | 'isNull' | 'notNull';

/** A filter on one column, set from the filter icon in its header. */
export interface ColumnFilter {
  column: string;
  op: FilterOp;
  value: string;
  /** Upper bound for 'between'. */
  value2: string;
}

export interface PageRequest {
  offset: number;
  limit: number;
  sort: string | null;
  desc: boolean;
  filter: string;
  columnFilters: ColumnFilter[];
}

/** A table column with what the Add row form needs. */
export interface Column {
  name: string;
  typeName: string;
  nullable: boolean;
  default: string | null;
  /** Filled in by the database (auto increment, identity, serial, generated). */
  auto: boolean;
}

/** One column set in Add row. `value: null` means NULL; columns not sent take their default. */
export interface CellValue {
  column: string;
  value: string | null;
}

export interface InsertResult {
  affected: number;
  note: string;
}

export interface Page {
  columns: string[];
  types: string[];
  rows: Row[];
  total: number;
}

/** A table of an open source, or a query result: both page and export the same way. */
export type Target =
  | { type: 'table'; sourceId: string; table: TableRef }
  | { type: 'result'; resultId: string };

export interface QueryInfo {
  resultId: string | null;
  columns: string[];
  total: number;
  truncated: boolean;
  message: string;
  note: string;
  ms: number;
}

export interface ExportInfo {
  path: string;
  rows: number;
  tables: number;
}

export interface Progress {
  bytes: number;
  total: number;
  rows: number;
}

export interface Settings {
  theme: 'system' | 'light' | 'dark';
  tempDir: string;
  pageSize: number;
}

export interface RecentFile {
  path: string;
  kind: string;
}
