import { updates, type Update } from '../../api';
import { get, set, toast } from '../../state/store';

let pending: Update | null = null;
const LATER_KEY = 'sqlsheet.update.later';

/** Looks for a newer release. Quiet on startup; says what happened when asked by hand. */
export async function checkForUpdate(byHand = false) {
  try {
    if (byHand) toast('Checking for updates…');
    const found = await updates.check();
    if (!found) {
      if (byHand) toast(`You have the latest version (${await updates.currentVersion()}).`);
      return;
    }
    // "Later" hides a version until the app is opened again, unless the user asks
    if (!byHand && sessionStorage.getItem(LATER_KEY) === found.version) return;
    pending = found;
    set({ update: { version: found.version, current: found.currentVersion, notes: found.body ?? '', phase: 'available', done: 0, total: null } });
  } catch (e) {
    // offline or GitHub unreachable: only worth mentioning when asked
    if (byHand) toast(`Could not check for updates: ${e instanceof Error ? e.message : String(e)}`, true);
  }
}

/** Downloads, verifies and installs the update, then restarts the app. */
export async function installUpdate() {
  const u = get().update;
  if (!pending || !u) return;
  const patch = (p: Partial<NonNullable<typeof u>>) => set((s) => ({ update: s.update && { ...s.update, ...p } }));
  patch({ phase: 'downloading', done: 0, total: null, error: undefined });
  try {
    await pending.downloadAndInstall((ev) => {
      if (ev.event === 'Started') patch({ total: ev.data.contentLength ?? null });
      else if (ev.event === 'Progress') set((s) => ({ update: s.update && { ...s.update, done: s.update.done + ev.data.chunkLength } }));
      else patch({ phase: 'installing' });
    });
    // Windows closes the app itself to run the installer; macOS and Linux restart here
    await updates.restart();
  } catch (e) {
    patch({ phase: 'failed', error: e instanceof Error ? e.message : String(e) });
  }
}

export function remindLater() {
  const u = get().update;
  if (u) sessionStorage.setItem(LATER_KEY, u.version);
  set({ update: null });
}

export const openReleaseNotes = () => {
  const u = get().update;
  if (u) updates.releasePage(u.version).catch(() => toast('Could not open the browser.', true));
};

/** First check a few seconds after start, so it never slows down opening the app. */
export function scheduleUpdateCheck() {
  if (import.meta.env.DEV) return () => {};
  const t = window.setTimeout(() => checkForUpdate(false), 4000);
  return () => window.clearTimeout(t);
}
