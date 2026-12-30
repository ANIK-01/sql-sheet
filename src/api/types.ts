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
  /** Colour marking this connection's tabs and sidebar entry ('' for none). */
  color?: string;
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
  | 'empty' | 'notEmpty' | 'isNull' | 'notNull'
  /** One of a list (IN) / none of a list (NOT IN): the values one per line in `value`. */
  | 'in' | 'notIn';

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
  /** When set, `filter` searches only the columns whose name contains this text. */
  columnSearch?: string;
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
  /** Part of the primary key. */
  primary: boolean;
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
  accent: 'blue' | 'teal' | 'violet' | 'amber' | 'rose';
  zebra: boolean;
  compact: boolean;
}

export interface RecentFile {
  path: string;
  kind: string;
}

/** Options for CREATE DATABASE: MySQL reads charset and collation, Postgres encoding and owner. */
export interface DatabaseOptions {
  charset: string;
  collation: string;
  encoding: string;
  owner: string;
}

export type ColumnDefault =
  | { kind: 'none' }
  | { kind: 'null' }
  | { kind: 'now' }
  | { kind: 'value'; value: string };

/** One column in Create table. */
export interface ColumnDef {
  name: string;
  typeName: string;
  /** "120" or "10,2"; empty when the type takes none. */
  length: string;
  nullable: boolean;
  primary: boolean;
  auto: boolean;
  default: ColumnDefault;
}

export interface TableDef {
  name: string;
  columns: ColumnDef[];
}

/** A change to databases, tables or rows: previewed as SQL first, then applied. */
export type Change =
  | { kind: 'createDatabase'; name: string; options: DatabaseOptions }
  | { kind: 'dropDatabase'; name: string }
  | { kind: 'createTable'; db: string | null; table: TableDef }
  | { kind: 'dropTable'; table: TableRef }
  | { kind: 'emptyTable'; table: TableRef }
  | { kind: 'deleteRows'; table: TableRef; columns: string[]; rows: unknown[][] }
  | { kind: 'deleteMatching'; table: TableRef; request: PageRequest }
  | { kind: 'updateCell'; table: TableRef; columns: string[]; row: unknown[]; column: string; value: string | null }
  | { kind: 'alterTable'; table: TableRef; ops: AlterOp[] }
  | { kind: 'updateRows'; table: TableRef; columns: string[]; rows: { row: unknown[]; set: { column: string; value: string | null }[] }[] };

export interface ChangePreview {
  sql: string;
  /** How rows are found, for deletes. */
  note: string;
  /** Rows that will be affected, where known first. */
  count: number | null;
}

export interface ChangeApplied {
  affected: number;
  /** The table it created, so it can be opened. */
  table: TableRef | null;
  note: string;
}

/** A .sql file before it is run in a database. */
export interface SqlFileInfo {
  size: number;
  /** "MySQL / MariaDB", "PostgreSQL" or "SQLite". */
  dialect: string;
  /** Set when the file seems written for another kind of database. */
  warning: string;
}

export interface SqlImportResult {
  statements: number;
  rows: number;
  seconds: number;
  note: string;
}

/** What a SQL dump holds. */
export interface DumpOptions {
  tables: TableRef[];
  structure: boolean;
  data: boolean;
  drop: boolean;
  createDatabase: boolean;
  objects: boolean;
  rowsPerInsert: number;
}

export interface DumpProgress {
  table: string;
  done: number;
  total: number;
  rows: number;
}

export interface DumpInfo {
  path: string;
  tables: number;
  views: number;
  objects: number;
  rows: number;
  seconds: number;
}

export type StructureColumn = Column & { comment: string; extra: string; defaultSql: string | null };

/** A column as the structure editor sends it. `defaultSql` is SQL as typed; null for none. */
export interface ColumnSpec {
  name: string;
  typeName: string;
  nullable: boolean;
  defaultSql: string | null;
  comment: string;
  /** Fills itself: auto increment (MySQL) or identity (Postgres). */
  auto: boolean;
}

export type AlterOp =
  | { kind: 'change'; column: string; to: ColumnSpec }
  | { kind: 'add'; to: ColumnSpec }
  | { kind: 'drop'; column: string }
  | { kind: 'tableComment'; comment: string }
  | { kind: 'addIndex'; name: string; indexType: IndexType; columns: string[] }
  | { kind: 'dropIndex'; name: string }
  | { kind: 'addForeignKey'; name: string; columns: string[]; refTable: string; refSchema: string; refColumns: string[]; onDelete: string; onUpdate: string }
  | { kind: 'dropForeignKey'; name: string }
  | { kind: 'moveColumn'; column: string | null; to: ColumnSpec; after: string | null }
  | { kind: 'renameTable'; to: string }
  | { kind: 'setEngine'; engine: string }
  | { kind: 'setCollation'; collation: string }
  | { kind: 'setAutoIncrement'; value: number };

/** The structure tab of a table. */
export interface TableStructure {
  columns: StructureColumn[];
  indexes: IndexInfo[];
  foreignKeys: ForeignKeyInfo[];
  comment: string;
  /** The database keeps comments (SQLite doesn't). */
  hasComments: boolean;
  /** What this database can change here. */
  caps: { primaryKey: boolean; fulltext: boolean; foreignKeys: boolean; tableOptions: boolean; moveColumns: boolean; auto: boolean };
  /** MySQL table options. */
  options: { engine: string; collation: string; autoIncrement: number | null; engines: string[]; collations: string[] };
}

export type FkAction = 'CASCADE' | 'RESTRICT' | 'SET NULL' | 'SET DEFAULT' | 'NO ACTION';

export interface ForeignKeyInfo {
  name: string;
  columns: string[];
  refTable: string;
  /** Postgres: the referenced table's schema. */
  refSchema: string;
  refColumns: string[];
  onDelete: string;
  onUpdate: string;
}

export type IndexType = 'index' | 'unique' | 'fulltext' | 'primary';

/** An index; a column name ends in " DESC" when sorted high first. */
export interface IndexInfo {
  name: string;
  columns: string[];
  unique: boolean;
  primary: boolean;
  fulltext: boolean;
  constraint: boolean;
}
