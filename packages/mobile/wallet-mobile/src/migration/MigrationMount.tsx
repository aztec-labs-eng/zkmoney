/**
 * MigrationMount — the runtime binding that makes the v4→v5 migration surface
 * live. Mounted once inside the app tree (below the wallet/network context), it:
 *
 *   1. runs `useMigrationDetection` against the canonical node,
 *   2. hosts `MigrationFlowProvider` so `useMigrationFlow` resolves for the overlay,
 *   3. renders `MigrationProgressOverlay`, made visible either by an in-flight
 *      migration (`phase !== "idle"`) OR by a detected migratable balance (the
 *      pre-start prompt, driven by detection's `has-migratable` CTA).
 *
 * `hasLocalState` probes the frozen generation's PXE store for content. It is a
 * presence heuristic — a precise balance read needs the frozen (v4) GenerationStack,
 * which is the harness-gated U7 exit seam. `createSteps` returns null until that
 * seam lands; the provider already skips gracefully, so the prompt shows but the
 * exit run is a no-op until the v4 ExitContext (portal/teeSigner/owner from
 * sdk-mobile-v4) is wired.
 */
import React, { useCallback } from "react"
import { open } from "@op-engineering/op-sqlite"
import type { GenerationManifestEntry } from "@obsidion/core/types"
import { generationStorePrefix, useAztecContext, type MigrationSteps } from "@obsidion/front-core"
import { NODE_URL } from "../config"
import { useMigrationDetection } from "./useMigrationDetection"
import { MigrationFlowProvider } from "./MigrationFlowProvider"
import { MigrationProgressOverlay } from "./MigrationProgressOverlay"

/**
 * Does the frozen generation's on-device PXE store hold state worth migrating?
 * Opens `{prefix}_pxe_data` (the same name `_layout` creates via `createStore`)
 * and counts rows. ponytail: presence heuristic, not a balance — any populated
 * store reads as migratable; tighten to a note-container/balance query once the
 * v4 stack can decrypt notes (U7).
 */
function makeHasLocalState(networkName: string) {
  return async (generation: GenerationManifestEntry): Promise<boolean> => {
    const dbName = `${generationStorePrefix(generation.version, networkName)}_pxe_data`
    let db: ReturnType<typeof open> | undefined
    try {
      db = open({ name: dbName })
      const { rows } = await db.execute("SELECT COUNT(*) AS n FROM data")
      const n = Number((rows?.[0] as { n?: number } | undefined)?.n ?? 0)
      return n > 0
    } catch {
      // No `data` table (store never initialized) → nothing to migrate.
      return false
    } finally {
      try {
        db?.close()
      } catch {
        // best-effort close
      }
    }
  }
}

export function MigrationMount({ children }: { children: React.ReactNode }) {
  const { currentNetwork } = useAztecContext()
  const networkName = currentNetwork?.name ?? ""

  const hasLocalState = useCallback(makeHasLocalState(networkName), [networkName])

  const { cta, migratable } = useMigrationDetection({ nodeUrl: NODE_URL, hasLocalState })

  // Exit execution seam (U7): builds MigrationSteps wrapping MigrationService +
  // getGenerationStack(frozenVersion). Returns null until the frozen v4
  // ExitContext (portal/teeSigner/owner from sdk-mobile-v4) is constructed —
  // harness-gated. The provider logs + skips on null, so the prompt is live but
  // the run no-ops until this returns real steps.
  const createSteps = useCallback((_frozenVersion: number): MigrationSteps | null => null, [])

  return (
    <MigrationFlowProvider createSteps={createSteps} frozenVersion={migratable?.version ?? null}>
      {children}
      <MigrationProgressOverlay balance="" promptVisible={cta === "has-migratable"} />
    </MigrationFlowProvider>
  )
}
