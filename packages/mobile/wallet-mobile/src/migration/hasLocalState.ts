// Frozen-generation PXE store probe backing migration detection.
import { open } from "@op-engineering/op-sqlite"
import RNFS from "react-native-fs"
import type { GenerationManifestEntry } from "@obsidion/core/types"
import {
  generationStorePrefix,
  legacyStoreBaseName,
  prePrefixLineageVersion,
} from "@obsidion/front-core"
import { isMigrationCompleted } from "./migrationCompleted"

/** Row count of a store's `data` table; 0 when the DB or table is absent. */
async function countStoreRows(dbName: string): Promise<number> {
  // Existence-check BEFORE open: op-sqlite `open` creates a missing DB, and a
  // probe-created empty file at the prefixed name would permanently trip
  // adoptLegacyPxeStore's exists-guard, blocking adoption's retry.
  if (!(await RNFS.exists(`${RNFS.LibraryDirectoryPath}/${dbName}`))) return 0
  let db: ReturnType<typeof open> | undefined
  try {
    db = open({ name: dbName })
    const { rows } = await db.execute("SELECT COUNT(*) AS n FROM data")
    return Number((rows?.[0] as { n?: number } | undefined)?.n ?? 0)
  } catch {
    // No `data` table (store never initialized) → nothing to migrate.
    return 0
  } finally {
    try {
      db?.close()
    } catch {
      // best-effort close
    }
  }
}

/**
 * Does the frozen generation's on-device PXE store hold state worth migrating?
 * Probes the prefixed store, then — for the pre-prefix lineage generation only —
 * the unprefixed legacy name (an alpha-era store adoption failed open on).
 * ponytail: presence heuristic, not a balance — any populated store reads as
 * migratable; tighten to a note-container/balance query once the v4 stack can
 * decrypt notes (U7).
 */
export function makeHasLocalState(networkName: string) {
  return async (generation: GenerationManifestEntry): Promise<boolean> => {
    // Already migrated → stop prompting. The row-count probe below can't tell (the store keeps
    // its spent notes), so the persisted completion flag is the authoritative signal.
    if (await isMigrationCompleted(generation.version)) return false
    const prefixed = `${generationStorePrefix(generation.version, networkName)}_pxe_data`
    if ((await countStoreRows(prefixed)) > 0) return true
    if (generation.version !== prePrefixLineageVersion()) return false
    return (await countStoreRows(legacyStoreBaseName(networkName))) > 0
  }
}
