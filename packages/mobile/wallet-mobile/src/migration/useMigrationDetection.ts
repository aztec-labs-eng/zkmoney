/**
 * useMigrationDetection (U8) — STAGED, UNVERIFIED (needs a simulator/device build).
 *
 * First runtime consumer of the front-core generation registry. Runs
 * `detectGenerations` at boot and on a net-new mid-session re-poll, and maps
 * the result to the prompt state via `migrationCtaState` — keeping a probe
 * error a distinct re-checkable `unknown`, never folded into "nothing to
 * migrate" (R17). The front-core detection + 3-state mapping are unit-tested;
 * this hook is the thin mobile binding.
 *
 * The store-balance probe (`hasLocalState`) is injected — it reads the
 * per-generation PXE store (U3 prefix). Wire it from the platform once the v4
 * store is opened alongside the canonical one.
 */
import { useCallback, useEffect, useRef, useState } from "react"
import type { GenerationManifestEntry } from "@obsidion/core/types"
import {
  detectGenerations,
  migrationCtaState,
  type GenerationDetection,
  type MigrationCtaState,
} from "@obsidion/front-core"

export interface MigrationDetectionDeps {
  /** Canonical node RPC URL the app is configured against. */
  nodeUrl: string
  /** Per-generation store probe: does this frozen gen hold a nonzero balance? */
  hasLocalState: (generation: GenerationManifestEntry) => Promise<boolean>
  /** Optional KTD3 registry cross-check (rejects a spoofed node version). */
  verifyCanonical?: (version: number) => Promise<boolean>
  /** Re-poll cadence for the mid-session cutover check, ms. Default 60s. */
  repollMs?: number
  /**
   * When true, skip probes (keep last detection). Set while a migration holds the
   * frozen PXE store so a mid-exit re-poll cannot race another sqlite open.
   */
  paused?: boolean
}

export interface MigrationDetectionState {
  cta: MigrationCtaState
  detection: GenerationDetection | null
  /** Convenience: the first migratable frozen generation (v1 handles one). */
  migratable: GenerationManifestEntry | null
  /** Force a re-probe (the `unknown`-state "try again" affordance). */
  recheck: () => void
}

export function useMigrationDetection(deps: MigrationDetectionDeps): MigrationDetectionState {
  const { nodeUrl, hasLocalState, verifyCanonical, repollMs = 60_000, paused = false } = deps
  const [detection, setDetection] = useState<GenerationDetection | null>(null)
  // Bump to force an out-of-band re-probe.
  const [tick, setTick] = useState(0)
  const mountedRef = useRef(true)

  const recheck = useCallback(() => setTick((t) => t + 1), [])

  // `paused` is a dep: pausing tears the probe loop down entirely, and un-pausing
  // re-probes IMMEDIATELY — a `recheck` fired mid-migration (onCompleted) must not
  // be swallowed and leave the stale CTA up until the next interval tick.
  useEffect(() => {
    if (paused) return
    mountedRef.current = true
    const run = async () => {
      try {
        const d = await detectGenerations({
          nodeUrl,
          hasLocalState,
          ...(verifyCanonical ? { verifyCanonical } : {}),
        })
        if (mountedRef.current) setDetection(d)
      } catch {
        // Detection itself failed (node unreachable) — leave prior state; the
        // interval retries. detectGenerations already swallows per-gen probe
        // errors into `probeFailed`, so this catch is the node-level fallback.
      }
    }
    void run()
    const id = setInterval(run, repollMs)
    return () => {
      mountedRef.current = false
      clearInterval(id)
    }
  }, [nodeUrl, hasLocalState, verifyCanonical, repollMs, tick, paused])

  const cta: MigrationCtaState = detection ? migrationCtaState(detection) : "none"
  return { cta, detection, migratable: detection?.migratable[0] ?? null, recheck }
}
