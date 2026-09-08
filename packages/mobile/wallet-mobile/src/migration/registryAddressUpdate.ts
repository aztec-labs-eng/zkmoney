/**
 * The migration's pre-exit registry self-heal. Builds a `updateRegistryAddress()` thunk from the
 * migration wiring site's already-resolved context and lands a gasless, r1-signed
 * `updateL2Address` through the account-service so the resolver record names the v5 L2 address
 * + canonical rollup. Runs from `resolveOwnSipaAddress` BEFORE the exit resolves its SIPA
 * recipient — the record's l2Address is what the refund's SIPA binds to.
 *
 * Passkey-only: skipped (logged) under IS_TEST_ACCOUNT or when the account has no passkey (the
 * recipient gate then fails closed with the flip-registry remedy). The heavy collaborators
 * (manifest fetch, the update runner, the webauthn read) are injectable so the deps-assembly seam
 * is testable without live HTTP/RPC.
 */
import { http, createPublicClient, type Address, type Hex, type PublicClient } from "viem"
import type { Network } from "@obsidion/core/constants"
import {
  extractPinnedOxideEnvTuple,
  pinnedEntryPolicy,
  requireNonZeroL1Address,
} from "@obsidion/core/oxide"
import {
  AccountServiceClient,
  AccountStorage,
  createOxideL1Reader,
  deriveBootstrapKey,
  type OxideL1Reader,
  type WebAuthnData,
} from "@obsidion/front-core"

import { makeOxideR1UserOpSigner } from "../platform/oxide/oxideR1UserOpSigner"
import { runOxideL2AddressUpdate } from "../platform/oxide/oxideL2AddressUpdate"
import { PasskeyAPIMobile } from "../platform/passkey/PasskeyAPIMobile"
import {
  AccountServiceAttestClient,
  appAttestAssertionProvider,
} from "../platform/accountService/AccountServiceAttestClient"
import { AppAttestStorage } from "../platform/appAttest/AppAttestStorage"
import { logger } from "@/utils/logger"

export interface RegistryAddressUpdateDeps {
  manifestUrl: string
  portal: string
  network: Network
  expectedGitSha?: string
  accountServiceUrl: string
  accountServiceTestMode: boolean
  isTestAccount: boolean
  l1RpcUrl: string
  chain: PublicClient["chain"]
  /** The v5 account's L2 address (bytes32 hex) to write into the record. */
  l2Address: string
  /** The wallet master secret (Fr/FieldLike) — the bootstrap key + oxideAccount derive from it. */
  getSecretKey: () => Promise<Parameters<typeof deriveBootstrapKey>[0] | undefined>
  // Injectable seams (defaulted for production; overridden in tests).
  fetchManifest?: (url: string) => Promise<unknown>
  getWebAuthnData?: () => Promise<WebAuthnData | undefined>
  makeL1Reader?: (client: PublicClient) => OxideL1Reader
  runUpdate?: typeof runOxideL2AddressUpdate
}

/** Build the in-flow `updateRegistryAddress()` thunk. Returns a no-op-with-log under test mode. */
export function makeRegistryAddressUpdate(deps: RegistryAddressUpdateDeps): () => Promise<void> {
  const {
    manifestUrl,
    portal,
    network,
    expectedGitSha,
    accountServiceUrl,
    accountServiceTestMode,
    isTestAccount,
    l1RpcUrl,
    chain,
    l2Address,
    getSecretKey,
    fetchManifest = async (url) => (await fetch(url)).json(),
    getWebAuthnData = () => AccountStorage.get().getWebAuthnDataForCurrentAccount(),
    makeL1Reader = createOxideL1Reader,
    runUpdate = runOxideL2AddressUpdate,
  } = deps

  return async () => {
    if (isTestAccount) {
      logger.log("[MigrationAddressUpdate] test account — skipping registry address update")
      return
    }
    const webauthnData = await getWebAuthnData()
    if (!webauthnData) {
      logger.warn("[MigrationAddressUpdate] no passkey on the current account — skipping")
      return
    }
    if (!accountServiceUrl) throw new Error("registry address update requires ACCOUNT_SERVICE_URL")

    const { tuple } = extractPinnedOxideEnvTuple(
      await fetchManifest(manifestUrl),
      { portal },
      pinnedEntryPolicy({ network, expectedGitSha }),
    )
    if (!tuple.accountMetadataRegistry || !tuple.entryPoint) {
      throw new Error(
        "registry address update: oxide manifest lacks accountMetadataRegistry/entryPoint",
      )
    }
    // Mainnet ships a zero accountFactory until oxide's ERC-4337 stack lands there — a zero is
    // truthy, so it must be rejected here or the prediction below is silently wrong.
    const factory = requireNonZeroL1Address(tuple.accountFactory, "accountFactory") as Address
    if (!/^\d+$/.test(tuple.rollupVersion ?? "")) {
      throw new Error("registry address update: oxide manifest rollupVersion missing/non-numeric")
    }

    const client = createPublicClient({ chain, transport: http(l1RpcUrl) }) as PublicClient
    const l1 = makeL1Reader(client)
    const masterSecret = await getSecretKey()
    if (!masterSecret) throw new Error("registry address update: master secret unavailable")
    const bootstrap = deriveBootstrapKey(masterSecret)
    const oxideAccount = await l1.predictAccountAddress(factory, bootstrap.address as Address)

    const accountService = new AccountServiceClient(accountServiceUrl, {
      testMode: accountServiceTestMode,
      // sponsor + bundle are gated; without this the client refuses to construct outside test mode.
      assertionProvider: appAttestAssertionProvider,
    })
    const attest = new AccountServiceAttestClient(
      accountService,
      {
        getAccountKeyId: () => AppAttestStorage.get().getAccountKeyId(),
        saveAccountKeyId: (keyId) => AppAttestStorage.get().saveAccountKeyId(keyId),
      },
      { testMode: accountServiceTestMode },
    )

    await runUpdate({
      accountMetadataRegistry: tuple.accountMetadataRegistry as Address,
      entryPoint: tuple.entryPoint as Address,
      oxideAccount,
      l2Address: l2Address as Hex,
      rollupVersion: BigInt(tuple.rollupVersion as string),
      signUserOpHash: makeOxideR1UserOpSigner({
        passkey: new PasskeyAPIMobile(),
        credentialId: webauthnData.credentialId,
        pubkey: webauthnData.pubkey,
        getAuthKeys: () => l1.getAuthKeys(oxideAccount),
      }),
      accountService,
      attest,
      l1,
    })
  }
}
