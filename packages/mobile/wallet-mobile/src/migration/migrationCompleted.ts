// Persisted set of frozen-generation rollup versions whose migration reached `done`.
// Migration detection (`hasLocalState`) is a store-PRESENCE heuristic and cannot tell "already
// migrated" — the v4 PXE store keeps its (now-spent) notes — so without this it would re-prompt
// forever. This is the authoritative stop-prompting signal.
import AsyncStorage from "@react-native-async-storage/async-storage"

const KEY = "@obsidion/migration/completed"

async function read(): Promise<number[]> {
  try {
    const raw = await AsyncStorage.getItem(KEY)
    const v = raw ? JSON.parse(raw) : []
    return Array.isArray(v) ? v.filter((n): n is number => typeof n === "number") : []
  } catch {
    return []
  }
}

export async function isMigrationCompleted(version: number): Promise<boolean> {
  return (await read()).includes(version)
}

export async function markMigrationCompleted(version: number): Promise<void> {
  const done = await read()
  if (done.includes(version)) return
  await AsyncStorage.setItem(KEY, JSON.stringify([...done, version]))
}
