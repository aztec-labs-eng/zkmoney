// Frozen-generation PXE store probe backing migration detection.
// File-presence only: op-sqlite allows ONE connection per DB name, and the exit
// runtime (plus the live PXE, pre-cutover) holds that connection — a COUNT(*) open
// here races with createStore and fails the exit with "Only one connection per database".
import RNFS from "react-native-fs"
import type { GenerationManifestEntry } from "@obsidion/core/types"
import {
  generationStorePrefix,
  legacyStoreBaseName,
  prePrefixLineageVersion,
} from "@obsidion/front-core"
import { isMigrationCompleted } from "./migrationCompleted"
import { hasRestoreMarkerForVersion } from "./restoreMarker"

async function storeFileExists(dbName: string): Promise<boolean> {
  return RNFS.exists(`${RNFS.LibraryDirectoryPath}/${dbName}`)
}

/**
 * Does the frozen generation hold state worth migrating for the current account?
 * Three signals, in order: a restore marker for the current account (a
 * cache-cleared device with no store file, reconstructed via restore login), the
 * prefixed store file — then, for the pre-prefix lineage generation only, the
 * unprefixed legacy name — and finally the injected on-chain fallback
 * (`recordIsOnFrozenRollup`): the account's own Registry record still naming the
 * frozen rollup, which survives a wiped marker/store and any login path. Presence
 * is a heuristic (any signal reads as migratable; the exit completes at amount 0
 * when nothing is exitable).
 *
 * `currentV5L2Address` is the logged-in v5 account, used for the per-account
 * completion check and the restore-marker lookup; omit it and detection is the
 * pure store-presence probe (unchanged for a device that never restored).
 *
 * The on-chain fallback runs strictly AFTER the completion short-circuit (a
 * completed migration whose record update is still pending must not re-prompt)
 * and after the local probes; `null`/error means unknown and falls back to the
 * local verdict, so RPC trouble can neither suppress nor fabricate a prompt.
 */
export function makeHasLocalState(
  networkName: string,
  currentV5L2Address?: string,
  recordIsOnFrozenRollup?: (generation: GenerationManifestEntry) => Promise<boolean | null>,
) {
  return async (generation: GenerationManifestEntry): Promise<boolean> => {
    // Detection is account-scoped (completion + restore marker key off the current
    // account). Before the account loads — a real cold-boot window — return false
    // rather than falling through to the raw store-file probe, which would
    // misclassify an already-migrated user (their v4 store keeps its spent notes)
    // and flash the prompt over boot. Detection re-runs when the account resolves.
    if (!currentV5L2Address) return false
    // Already migrated → stop prompting. Presence can't tell (the store keeps its
    // spent notes), so the persisted completion flag is the authoritative signal.
    if (await isMigrationCompleted(generation.version, currentV5L2Address)) return false
    if (await hasRestoreMarkerForVersion(currentV5L2Address, generation.version)) return true
    const prefixed = `${generationStorePrefix(generation.version, networkName)}_pxe_data`
    if (await storeFileExists(prefixed)) return true
    if (
      generation.version === prePrefixLineageVersion() &&
      (await storeFileExists(legacyStoreBaseName(networkName)))
    ) {
      return true
    }
    if (!recordIsOnFrozenRollup) return false
    try {
      return (await recordIsOnFrozenRollup(generation)) === true
    } catch {
      return false
    }
  }
}
