/** Column types offered in Create table, per database. `len` is the length shown first
 *  (empty = the type takes none); `int` types can be Auto; `now` types can default to now. */
export interface TypeOption {
  name: string;
  len?: string;
  int?: boolean;
  now?: boolean;
}

const MYSQL: TypeOption[] = [
  { name: 'INT', int: true }, { name: 'BIGINT', int: true }, { name: 'SMALLINT', int: true }, { name: 'TINYINT', int: true },
  { name: 'VARCHAR', len: '255' }, { name: 'CHAR', len: '10' }, { name: 'TEXT' }, { name: 'LONGTEXT' },
  { name: 'DECIMAL', len: '10,2' }, { name: 'DOUBLE' }, { name: 'FLOAT' },
  { name: 'DATE' }, { name: 'DATETIME', now: true }, { name: 'TIMESTAMP', now: true }, { name: 'TIME' },
  { name: 'BOOLEAN' }, { name: 'JSON' }, { name: 'BLOB' },
];

const POSTGRES: TypeOption[] = [
  { name: 'integer', int: true }, { name: 'bigint', int: true }, { name: 'smallint', int: true },
  { name: 'varchar', len: '255' }, { name: 'char', len: '10' }, { name: 'text' },
  { name: 'numeric', len: '10,2' }, { name: 'double precision' }, { name: 'real' },
  { name: 'date' }, { name: 'timestamp', now: true }, { name: 'timestamptz', now: true }, { name: 'time' },
  { name: 'boolean' }, { name: 'jsonb' }, { name: 'json' }, { name: 'uuid' }, { name: 'bytea' },
];

const SQLITE: TypeOption[] = [
  { name: 'INTEGER', int: true }, { name: 'TEXT' }, { name: 'REAL' }, { name: 'NUMERIC' }, { name: 'BLOB' },
  { name: 'DATETIME', now: true },
];

export function typesFor(driver: string): TypeOption[] {
  if (driver === 'mysql') return MYSQL;
  if (driver === 'postgres') return POSTGRES;
  return SQLITE;
}

export const findType = (list: TypeOption[], name: string) => list.find((t) => t.name.toLowerCase() === name.trim().toLowerCase());
