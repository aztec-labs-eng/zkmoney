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
 * `createSteps` wires the REAL frozen-v4 exit runtime (mobileV4Prover →
 * sdk-mobile-v4's createV4ExitRuntime): boot the v4 PXE on the v4 store, enumerate
 * refundable notes, build the escape proof with the remote TEE co-signature. The
 * exit flips the ambient native toolchain to v4 for its duration (`afterExit`
 * restores canonical — v5 background ops may transiently fail and retry meanwhile).
 * Submit/reclaim stay relayer-delegated (deferred legs in createMigrationSteps).
 */
import React, { useCallback } from "react"
import type { GenerationManifestEntry, NetworkType } from "@obsidion/core/types"
import { GENERATIONS, L1_CHAIN_ID, Network } from "@obsidion/core/constants"
import {
  TestAlphaAuthService,
  useAztecContext,
  type MigrationSteps,
} from "@obsidion/front-core"
import {
  IS_TEST_ACCOUNT,
  L1_RPC_URL,
  NODE_URL,
  toDeviceUrl,
  USE_HARDCODED_ARTIFACT,
  USE_LOCAL_ARTIFACT_FOR_TOKEN,
} from "../config"
import { MobileAlphaAuthService } from "../platform/passkey/MobileAlphaAuthService"
import { TestModeAsyncStorageMasterKeyVault } from "../platform/passkey/TestModeAsyncStorageMasterKeyVault"
import { asyncStorageAdapter } from "../platform/adapters"
import { makeHasLocalState } from "./hasLocalState"
import { useMigrationDetection } from "./useMigrationDetection"
import { createMigrationSteps } from "./createMigrationSteps"
import { buildExitBundleRequest } from "./buildExitRequest"
import { makeDeviceV4Prover, restoreCanonicalToolchain } from "./mobileV4Prover"
import { getGenerationToolchain } from "../platform/generationToolchain"
import { MigrationFlowProvider } from "./MigrationFlowProvider"
import { MigrationProgressOverlay } from "./MigrationProgressOverlay"

export function MigrationMount({ children }: { children: React.ReactNode }) {
  const { currentNetwork } = useAztecContext()
  const networkName = currentNetwork?.name ?? ""
  const networkType = (currentNetwork?.type ?? Network.SANDBOX) as NetworkType

  const hasLocalState = useCallback(makeHasLocalState(networkName), [networkName])

  const { cta, migratable } = useMigrationDetection({ nodeUrl: NODE_URL, hasLocalState })

  const createSteps = useCallback(
    (frozenVersion: number): MigrationSteps | null => {
      const frozen = GENERATIONS.find(
        (g: GenerationManifestEntry) => g.version === frozenVersion && g.status === "frozen",
      )
      if (!frozen) return null

      // Same singletons _layout builds at boot — .get() returns the existing one.
      const authService = IS_TEST_ACCOUNT
        ? TestAlphaAuthService.get(asyncStorageAdapter, new TestModeAsyncStorageMasterKeyVault())
        : MobileAlphaAuthService.get()

      const { prover, getRequestInputs } = makeDeviceV4Prover({
        frozen,
        networkName,
        network: networkType,
        isTestAccount: IS_TEST_ACCOUNT,
        l1RpcUrl: L1_RPC_URL,
        // ponytail: L1 chain is the harness/sandbox LOCAL anvil; switch by
        // network when a real testnet cutover is scheduled.
        l1ChainId: L1_CHAIN_ID.LOCAL,
        authService,
        // The frozen band's own registry — the app's base URLs now point at the
        // canonical (v5) band. Artifact flags mirror the boot contractServiceOptions:
        // without useHardcodedArtifact the v4 service tries a remote artifact
        // download that sandbox doesn't serve ("Cannot fetch artifact ...").
        contractOptions: {
          useHardcodedArtifact: USE_HARDCODED_ARTIFACT,
          useLocalArtifactForToken: USE_LOCAL_ARTIFACT_FOR_TOKEN,
          addressRegistryURL: frozen.services?.addressRegistry
            ? toDeviceUrl(`${frozen.services.addressRegistry}/addresses`)
            : undefined,
        },
        toDeviceUrl,
      })

      return createMigrationSteps({
        frozenVersion,
        prover,
        buildRequest: async () => buildExitBundleRequest(await getRequestInputs()),
        // Re-assert the frozen generation's ambient native selectors — a prior
        // exit's afterExit restored the canonical ones (side-effect-only; cheap).
        beforeExit: async () => {
          await getGenerationToolchain(frozen.version)
        },
        afterExit: restoreCanonicalToolchain,
      })
    },
    [networkName, networkType],
  )

  return (
    <MigrationFlowProvider createSteps={createSteps} frozenVersion={migratable?.version ?? null}>
      {children}
      <MigrationProgressOverlay balance="" promptVisible={cta === "has-migratable"} />
    </MigrationFlowProvider>
  )
}
