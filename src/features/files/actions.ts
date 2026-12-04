import { open } from '@tauri-apps/plugin-dialog';
import { api } from '../../api';
import { fail, get, set, toast } from '../../state/store';
import { fileName, newId } from '../../shared/format';
import { addSource, refreshSaved } from '../explorer/actions';
import { openTable } from '../tabs/actions';

export const FILE_FILTERS = [
  { name: 'All supported', extensions: ['db', 'sqlite', 'sqlite3', 'db3', 's3db', 'sl3', 'sql', 'dump', 'csv', 'tsv', 'txt', 'xlsx', 'xlsm'] },
  { name: 'SQLite 3 database', extensions: ['db', 'sqlite', 'sqlite3', 'db3', 's3db', 'sl3'] },
  { name: 'SQL dump', extensions: ['sql', 'dump'] },
  { name: 'CSV / TSV', extensions: ['csv', 'tsv', 'txt'] },
  { name: 'Excel workbook', extensions: ['xlsx', 'xlsm'] },
];

export async function pickFiles() {
  const picked = await open({ multiple: true, title: 'Open a database or data file', filters: FILE_FILTERS }).catch(fail);
  const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
  if (paths.length) await openPaths(paths);
}

/** Opens files one by one. Big .sql / CSV / XLSX files show progress and can be canceled. */
export async function openPaths(paths: string[]) {
  for (const path of paths) {
    const already = Object.values(get().sources).find((s) => s.info.file === path);
    if (already) {
      toast(`${fileName(path)} is already open.`);
      continue;
    }
    const id = newId('i');
    set({ importJob: { id, file: path, progress: null } });
    try {
      const info = await api.files.open(path, id, (p) => set((s) => (s.importJob?.id === id ? { importJob: { ...s.importJob, progress: p } } : {})));
      await addSource(info);
      if (info.note) toast(`${info.label}: ${info.note}`);
      const first = get().sources[info.id]?.dbs?.main?.tables?.[0];
      if (first) openTable(info.id, first.table, first.label);
    } catch (e) {
      const msg = (e as Error).message;
      if (/canceled/i.test(msg)) toast('Opening canceled.');
      else fail(new Error(`${fileName(path)}: ${msg}`));
    } finally {
      set((s) => (s.importJob?.id === id ? { importJob: null } : {}));
    }
  }
  refreshSaved().catch(() => {});
}

export function cancelImport() {
  const job = get().importJob;
  if (job) api.files.cancel(job.id).catch(() => {});
}
