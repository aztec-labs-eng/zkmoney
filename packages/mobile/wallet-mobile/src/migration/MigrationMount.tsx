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
 * presence heuristic — a precise balance read needs the frozen (v4) GenerationStack.
 * `createSteps` returns real `MigrationSteps` for a frozen generation (null only for
 * an unknown/non-frozen version); `buildExit` is live and fails loud until the U6
 * device-gated v4 runtime (PXE + signer + native bb/acvm) is packaged — never a no-op.
 */
import React, { useCallback } from "react"
import type { GenerationManifestEntry } from "@obsidion/core/types"
import { GENERATIONS, L1_CHAIN_ID } from "@obsidion/core/constants"
import { useAztecContext, type MigrationSteps } from "@obsidion/front-core"
import { L1_RPC_URL, NODE_URL } from "../config"
import { makeHasLocalState } from "./hasLocalState"
import { useMigrationDetection } from "./useMigrationDetection"
import { createMigrationSteps } from "./createMigrationSteps"
import { buildExitBundleRequest } from "./buildExitRequest"
import { assembleExitRequestInputs, makeDeviceV4Prover } from "./mobileV4Prover"
import { MigrationFlowProvider } from "./MigrationFlowProvider"
import { MigrationProgressOverlay } from "./MigrationProgressOverlay"

export function MigrationMount({ children }: { children: React.ReactNode }) {
  const { currentNetwork } = useAztecContext()
  const networkName = currentNetwork?.name ?? ""

  const hasLocalState = useCallback(makeHasLocalState(networkName), [networkName])

  const { cta, migratable } = useMigrationDetection({ nodeUrl: NODE_URL, hasLocalState })

  // Exit execution seam: build the frozen v4 MigrationSteps. `buildExit` is live
  // (registers the v4 stack + creates the escape proof); submit/reclaim are the
  // relayer-delegated legs (deferred). The v4 proving runtime + secret inputs are
  // the U6 device-gated seam inside mobileV4Prover — until packaged, a migrate tap
  // fails loud, not silently. Returns null only for an unknown/non-frozen version.
  const createSteps = useCallback((frozenVersion: number): MigrationSteps | null => {
    const frozen = GENERATIONS.find(
      (g: GenerationManifestEntry) => g.version === frozenVersion && g.status === "frozen",
    )
    if (!frozen) return null
    return createMigrationSteps({
      frozenVersion,
      prover: makeDeviceV4Prover(),
      buildRequest: () =>
        buildExitBundleRequest(
          assembleExitRequestInputs({
            frozen,
            // ponytail: L1 chain is the harness/sandbox LOCAL anvil; switch by
            // network when a real testnet cutover is scheduled.
            config: { nodeUrl: NODE_URL, l1RpcUrl: L1_RPC_URL, l1ChainId: L1_CHAIN_ID.LOCAL },
          }),
        ),
    })
  }, [])

  return (
    <MigrationFlowProvider createSteps={createSteps} frozenVersion={migratable?.version ?? null}>
      {children}
      <MigrationProgressOverlay balance="" promptVisible={cta === "has-migratable"} />
    </MigrationFlowProvider>
  )
}
