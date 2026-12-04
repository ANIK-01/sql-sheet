// In-app updates. The Rust updater plugin checks GitHub for latest.json, downloads the
// signed installer, verifies it with the public key in tauri.conf.json and installs it.
import { getVersion } from '@tauri-apps/api/app';
import { openUrl } from '@tauri-apps/plugin-opener';
import { relaunch } from '@tauri-apps/plugin-process';
import { check, type DownloadEvent, type Update } from '@tauri-apps/plugin-updater';

export type { Update, DownloadEvent };

export const updates = {
  /** The newer release, or null when this is the latest. */
  check: () => check({ timeout: 15000 }),
  currentVersion: () => getVersion(),
  restart: () => relaunch(),
  releasePage: (version: string) => openUrl(`https://github.com/ANIK-01/sql-sheet/releases/tag/v${version}`),
};
