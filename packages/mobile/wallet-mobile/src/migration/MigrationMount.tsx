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
 * `hasLocalState` probes the frozen generation's PXE store for content (file
 * presence — no second sqlite open; op-sqlite allows one connection per DB).
 * A precise balance read needs the frozen (v4) GenerationStack.
 * `createSteps` wires the REAL frozen-v4 exit runtime (mobileV4Prover →
 * sdk-mobile-v4's createV4ExitRuntime): boot the v4 PXE on the v4 store, enumerate
 * refundable notes, build the escape proof with the remote TEE co-signature, and encode it
 * as an L1 operation broadcast on the canonical rollup for a relayer to execute. Funds land
 * at the user's own v5 SIPA address, where the normal deposit discovery→sweep→claim pipeline
 * picks them up as a regular SIPA deposit. The proving legs hold the frozen generation's
 * toolchain lease; the broadcast runs after it releases, on the canonical fork.
 * The SIPA resolver is built once the v5 account + tag are ready — absent (e.g.
 * pre-onboarding) → the whole migration defers.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { GenerationManifestEntry, NetworkType, OxideEnvTuple } from "@obsidion/core/types"
import { GENERATIONS, Network } from "@obsidion/core/constants"
import {
  SIPADepositStore,
  TestAlphaAuthService,
  TransactionStorage,
  eligibleEscrowRows,
  markPaylinkMigrated,
  useAccountContext,
  useAztecContext,
  type MigrationSteps,
  type PaylinkTransaction,
} from "@obsidion/front-core"
import { ccipRequest, createPublicClient, http, type PublicClient } from "viem"
import { AztecAddress } from "@aztec/aztec.js/addresses"
import {
  ACCOUNT_SERVICE_TEST_MODE,
  ACCOUNT_SERVICE_URL,
  IS_TEST_ACCOUNT,
  L1_RPC_URL,
  NETWORK,
  NODE_URL,
  OXIDE_ENV_OVERRIDE,
  toDeviceUrl,
  USE_HARDCODED_ARTIFACT,
  USE_LOCAL_ARTIFACT_FOR_TOKEN,
} from "../config"
import { TARGET_CHAIN } from "../wallet/config"
import { MobileAlphaAuthService } from "../platform/passkey/MobileAlphaAuthService"
import { TestModeAsyncStorageMasterKeyVault } from "../platform/passkey/TestModeAsyncStorageMasterKeyVault"
import { asyncStorageAdapter } from "../platform/adapters"
import { useCurrentWalletIdentity } from "../profile/useUserProfile"
import { makeHasLocalState } from "./hasLocalState"
import { migrateLegacyCompletionOnce } from "./migrationCompleted"
import { loadOxideManifestTuple } from "../platform/oxide/loadOxideManifestTuple"
import { readOwnRegistryUser } from "../platform/oxide/ownRegistryRecord"
import { broadcastExitOperation } from "./broadcastExitOperation"
import { useMigrationDetection } from "./useMigrationDetection"
import { createMigrationSteps } from "./createMigrationSteps"
import { makeDepositExitEnumeration, memoizeDepositExitEnumeration } from "./depositExitDeps"
import { buildExitBundleRequest } from "./buildExitRequest"
import { makeReclaimViaSipaDeps } from "./reclaimDeps"
import { makeDeviceV4Prover, restoreCanonicalToolchain } from "./mobileV4Prover"
import { bindGenerationToolchainUnlocked } from "../platform/generationToolchain"
import { MigrationFlowProvider } from "./MigrationFlowProvider"
import { MigrationProgressOverlay } from "./MigrationProgressOverlay"
import { makeRegistryAddressUpdate } from "./registryAddressUpdate"

export function MigrationMount({ children }: { children: React.ReactNode }) {
  const { currentNetwork, obsidionWallet } = useAztecContext()
  // The canonical broadcaster address. Resolved here rather than inside createSteps so a
  // migration never starts against a half-resolved manifest — createSteps gates on it.
  const [oxideTuple, setOxideTuple] = useState<OxideEnvTuple | null>(null)
  useEffect(() => {
    let cancelled = false
    void loadOxideManifestTuple()
      .then((t) => {
        if (!cancelled) setOxideTuple(t)
      })
      .catch((err) => console.warn("[MigrationMount] oxide tuple resolution failed:", err))
    return () => {
      cancelled = true
    }
  }, [])
  const networkName = currentNetwork?.name ?? ""
  const networkType = (currentNetwork?.type ?? Network.SANDBOX) as NetworkType

  const { getSecretKey, obsidionAccount } = useAccountContext()
  const walletIdentity = useCurrentWalletIdentity()
  const userTag = walletIdentity.tag ?? ""

  // CCIP-capable L1 read client for the reclaim's SIPA resolve — same construction the
  // receive flow uses (sandbox rewrites the on-chain gateway host to the dev-machine LAN IP).
  const publicClient = useMemo(
    () =>
      createPublicClient({
        chain: TARGET_CHAIN,
        transport: http(L1_RPC_URL, { batch: true, timeout: 10_000 }),
        ...(NETWORK === Network.SANDBOX
          ? {
              ccipRead: {
                request: (params) => ccipRequest({ ...params, urls: params.urls.map(toDeviceUrl) }),
              },
            }
          : {}),
      }),
    [],
  )

  const v5Address = obsidionAccount?.getAddress().toString().toLowerCase()

  // Attribute any pre-scoping legacy completion flag to this account once the
  // account is known (before any restore can have happened — see
  // migrationCompleted.ts), so a later restored account can't be masked by it.
  useEffect(() => {
    if (v5Address) void migrateLegacyCompletionOnce(v5Address)
  }, [v5Address])

  // getSecretKey is recreated on every AccountProvider render; read it through a
  // ref so recordIsOnFrozenRollup (and therefore hasLocalState and detection's
  // effect) keeps a stable identity across unrelated re-renders.
  const getSecretKeyRef = useRef(getSecretKey)
  getSecretKeyRef.current = getSecretKey

  // Own-record on-chain fallback for detection: a restored account with wiped
  // marker/store still has its Registry record on the frozen rollup. Unknown
  // (null) on any failure or before the manifest resolves — detection then falls
  // back to the local probes. The underlying read is TTL-cached in the shared
  // helper, so the 60s poll doesn't hammer the RPC.
  const recordIsOnFrozenRollup = useCallback(
    async (generation: GenerationManifestEntry): Promise<boolean | null> => {
      if (!oxideTuple) return null
      try {
        const { user } = await readOwnRegistryUser({
          network: NETWORK,
          tuple: oxideTuple,
          client: publicClient as unknown as PublicClient,
          getSecretKey: () => getSecretKeyRef.current(),
        })
        return user ? user.rollupVersion === BigInt(generation.version) : null
      } catch {
        return null
      }
    },
    [oxideTuple, publicClient],
  )

  const hasLocalState = useCallback(
    makeHasLocalState(networkName, v5Address, recordIsOnFrozenRollup),
    [networkName, v5Address, recordIsOnFrozenRollup],
  )
  const [migrationRunning, setMigrationRunning] = useState(false)

  const { cta, migratable, recheck } = useMigrationDetection({
    nodeUrl: NODE_URL,
    hasLocalState,
    paused: migrationRunning,
  })

  // Pre-exit registry self-heal (gasless, r1-signed updateUserL2Address): re-points the record at
  // this wallet's v5 L2 address + the canonical rollup BEFORE the exit resolves its SIPA recipient
  // (the record's l2Address is what the SIPA binds to). No-ops under test mode / no passkey — the
  // recipient gate then fails closed with the flip-registry remedy.
  const updateRegistryAddress = useMemo(() => {
    if (!v5Address) return undefined
    return makeRegistryAddressUpdate({
      manifestUrl: OXIDE_ENV_OVERRIDE.manifestUrl,
      manifestVersion: OXIDE_ENV_OVERRIDE.version,
      accountServiceUrl: ACCOUNT_SERVICE_URL,
      accountServiceTestMode: ACCOUNT_SERVICE_TEST_MODE,
      isTestAccount: IS_TEST_ACCOUNT,
      l1RpcUrl: L1_RPC_URL,
      chain: TARGET_CHAIN,
      l2Address: v5Address,
      getSecretKey,
    })
  }, [v5Address, getSecretKey])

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

      // The SIPA resolver is canonical-side (v5 band) and needs the v5 account + profile tag.
      // Straight-to-SIPA makes it a hard dependency of the EXIT (it is the refund's
      // l1Recipient), so if they aren't ready yet, defer the WHOLE migration by returning
      // null — MigrationFlowProvider.drive skips and re-drives once createSteps rebuilds
      // (its deps include obsidionAccount/userTag). Never run with an unresolvable recipient.
      const v5Account = obsidionAccount?.getAddress().toString()
      if (!v5Account || !userTag) return null
      // The broadcast is a v5 transaction from the user's own account, so the canonical wallet
      // and the broadcaster address are hard dependencies of the exit — same deferral rule.
      const broadcasterAddress = oxideTuple?.l2SipaBroadcaster
      if (!obsidionWallet || !broadcasterAddress) return null
      const reclaimDeps = makeReclaimViaSipaDeps({
        userTag,
        v5Account,
        manifestUrl: OXIDE_ENV_OVERRIDE.manifestUrl,
        manifestVersion: OXIDE_ENV_OVERRIDE.version,
        publicClient,
        chain: TARGET_CHAIN,
        selfHealRecord: updateRegistryAddress,
      })

      // Escrow exit units: the decode-gated eligible paylink rows, resolved once per
      // v4-runtime boot (the boot is memoized per frozen version, so a same-process retry
      // reuses this list; a fresh process re-reads live rows). Only raw row strings cross
      // the seam — the runtime parses and derives keys in-realm.
      const transactionStorage = TransactionStorage.get(asyncStorageAdapter)
      const getPaylinkDescriptors = async () => {
        const rows = await eligibleEscrowRows(await transactionStorage.getTransactions())
        return rows.map((row) => ({
          link: row.paylink as string,
          taggingSecret: row.taggingSecret as string,
          txHash: row.txHash,
        }))
      }
      // Human label for the failure copy: counterparty + display amount off the stored row.
      const describePaylink = async (txHashPrefix: string): Promise<string | null> => {
        const rows = (await transactionStorage.getTransactions()) as PaylinkTransaction[]
        const row = rows.find((r) => r.txHash?.startsWith(txHashPrefix))
        if (!row) return null
        const to = row.to ? `to ${row.to}` : "link"
        const amount = row.token?.amount != null ? ` ($${row.token.amount})` : ""
        return `${to}${amount}`
      }

      // Swept-deposit exit units: one enumeration source feeds the prover (candidates,
      // resolved at boot) and the step layer (residuals onto the record) — attempt-scoped
      // memo, so both read the SAME enumeration within an attempt; beforeExit invalidates
      // so a retry re-enumerates.
      const depositEnumeration =
        frozen.portalAddress && frozen.nodeUrl
          ? memoizeDepositExitEnumeration(
              makeDepositExitEnumeration({
                frozenNodeUrl: toDeviceUrl(frozen.nodeUrl),
                frozenPortalAddress: frozen.portalAddress,
                publicClient,
                store: SIPADepositStore.get(asyncStorageAdapter),
              }),
            )
          : undefined

      const { prover, getRequestInputs } = makeDeviceV4Prover({
        frozen,
        networkName,
        network: networkType,
        isTestAccount: IS_TEST_ACCOUNT,
        l1RpcUrl: L1_RPC_URL,
        l1ChainId: TARGET_CHAIN.id,
        authService,
        // The frozen band's own registry — the app's base URLs now point at the
        // canonical (v5) band. Pin the frozen slot's object directly: the hosted
        // registry (CloudFront) only serves /addresses/<version>.json, and the local
        // Express registry serves the same route. Artifact flags mirror the boot
        // contractServiceOptions: without useHardcodedArtifact the v4 service tries
        // a remote artifact download that sandbox doesn't serve ("Cannot fetch artifact ...").
        contractOptions: {
          useHardcodedArtifact: USE_HARDCODED_ARTIFACT,
          useLocalArtifactForToken: USE_LOCAL_ARTIFACT_FOR_TOKEN,
          addressRegistryURL: frozen.services?.addressRegistry
            ? toDeviceUrl(
                `${frozen.services.addressRegistry}/addresses/${
                  frozen.contractServiceVersion ?? "0.0.2"
                }.json`,
              )
            : undefined,
        },
        // Remote networks read the frozen v4 tuple from the shipped dual-band oxide
        // manifest; sandbox keeps the frozen registry's /oxide/sandbox.json fallback.
        frozenManifestUrl: NETWORK === Network.SANDBOX ? undefined : OXIDE_ENV_OVERRIDE.manifestUrl,
        // Anchor-state witnesses are cached the first time they're fetched — the node
        // prunes the freeze block's world state within hours, and the cache lets a
        // later proving run still succeed.
        witnessCache: asyncStorageAdapter,
        toDeviceUrl,
        // The refund recipient = the user's own v5 SIPA address (gated on the Registry being on
        // the canonical rollup); bound into the escape proof. No L1 signer — a relayer executes it.
        resolveL1Recipient: reclaimDeps.resolveOwnSipaAddress,
        getPaylinkDescriptors,
        ...(depositEnumeration
          ? { getDepositCandidates: async () => (await depositEnumeration.get()).candidates }
          : {}),
      })

      return createMigrationSteps({
        frozenVersion,
        prover,
        buildRequest: async () => buildExitBundleRequest(await getRequestInputs()),
        canonicalAccount: async () => v5Account,
        // "finalized" is the node's own view; no wall-clock fallback, since firing early would
        // publish an extra live operation for no benefit.
        finalizedL2Block: async () => Number(await obsidionWallet.node.getBlockNumber("finalized")),
        broadcastOperation: (payload) =>
          broadcastExitOperation(
            {
              wallet: obsidionWallet,
              node: obsidionWallet.node,
              sender: AztecAddress.fromStringUnsafe(v5Account),
              broadcasterAddress,
            },
            payload,
          ),
        // Re-assert the frozen generation's ambient native selectors — a prior
        // exit's afterExit restored the canonical ones (side-effect-only; cheap).
        // Also starts a fresh enumeration attempt (retry must re-enumerate).
        // Unlocked: the step already holds the frozen lease around this hook.
        beforeExit: async () => {
          depositEnumeration?.invalidate()
          await bindGenerationToolchainUnlocked(frozen.version)
        },
        afterExit: restoreCanonicalToolchain,
        markMigrated: (rowTxHash) => markPaylinkMigrated(rowTxHash, transactionStorage),
        describePaylink,
        ...(depositEnumeration ? { getDepositCandidates: depositEnumeration.get } : {}),
      })
    },
    [
      networkName,
      networkType,
      obsidionAccount,
      userTag,
      publicClient,
      updateRegistryAddress,
      // Both gate createSteps to null until they resolve; without them here the provider
      // would keep the deferred (null) steps and never re-drive once they arrive.
      obsidionWallet,
      oxideTuple,
    ],
  )

  return (
    <MigrationFlowProvider
      createSteps={createSteps}
      frozenVersion={migratable?.version ?? null}
      onCompleted={recheck}
      onRunningChange={setMigrationRunning}
      account={v5Address}
      updateRegistryAddress={updateRegistryAddress}
    >
      {children}
      <MigrationProgressOverlay balance="" promptVisible={cta === "has-migratable"} />
    </MigrationFlowProvider>
  )
}
