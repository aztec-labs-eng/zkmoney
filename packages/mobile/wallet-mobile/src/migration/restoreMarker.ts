// Restore markers: the signal that a frozen-generation account was reconstructed
// via restore login (tag + passkey) on a device with NO local v4 store. Migration
// detection is otherwise a file-presence probe, which a cache-cleared/reinstalled
// device fails — so a restored account leaves this note, keyed by its NEW v5 L2
// address, and detection treats a matching note as migratable state.
//
// One AsyncStorage map (v5 address -> marker) serves both queries detection needs:
// "does THIS account have a marker for THIS frozen version?" and "has ANY restore
// happened on this device?" (the latter gates trust in the account-less legacy
// completion flag — see migrationCompleted.ts).
import AsyncStorage from "@react-native-async-storage/async-storage"

const KEY = "@obsidion/migration/restoreMarkers/v1"

export interface RestoreMarker {
  /** The frozen generation's on-chain rollup version this account restores from. */
  frozenRollupVersion: number
  /** The account's v4-class L2 address (its stored/registry identity pre-migration). */
  v4L2Address: string
  /** Epoch ms the marker was written (diagnostic). */
  at: number
}

type MarkerMap = Record<string, RestoreMarker>

const norm = (addr: string): string => addr.toLowerCase()

async function readAll(): Promise<MarkerMap> {
  try {
    const raw = await AsyncStorage.getItem(KEY)
    const v = raw ? JSON.parse(raw) : {}
    return v && typeof v === "object" ? (v as MarkerMap) : {}
  } catch {
    return {}
  }
}

async function writeAll(map: MarkerMap): Promise<void> {
  await AsyncStorage.setItem(KEY, JSON.stringify(map))
}

export async function writeRestoreMarker(
  v5L2Address: string,
  marker: Omit<RestoreMarker, "at"> & { at: number },
): Promise<void> {
  const map = await readAll()
  map[norm(v5L2Address)] = marker
  await writeAll(map)
}

export async function readRestoreMarker(v5L2Address: string): Promise<RestoreMarker | undefined> {
  return (await readAll())[norm(v5L2Address)]
}

/** Does THIS account carry a restore marker for THIS frozen generation? */
export async function hasRestoreMarkerForVersion(
  v5L2Address: string,
  frozenVersion: number,
): Promise<boolean> {
  const marker = (await readAll())[norm(v5L2Address)]
  return marker?.frozenRollupVersion === frozenVersion
}

/** Has ANY account been restored on this device? Gates trust in the legacy completion flag. */
export async function anyRestoreMarkerExists(): Promise<boolean> {
  return Object.keys(await readAll()).length > 0
}

export async function clearRestoreMarker(v5L2Address: string): Promise<void> {
  const map = await readAll()
  if (delete map[norm(v5L2Address)]) await writeAll(map)
}
