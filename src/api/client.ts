import { invoke } from '@tauri-apps/api/core';

/** Calls a Rust command. Errors arrive as readable messages and are rethrown as Error. */
export async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    throw new Error(typeof e === 'string' ? e : e instanceof Error ? e.message : JSON.stringify(e));
  }
}
