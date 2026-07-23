/**
 * The migration's pre-exit registry self-heal. Builds a `updateRegistryAddress()` thunk from the
 * migration wiring site's already-resolved context and lands a gasless, r1-signed
 * `updateUserL2Address` through the account-service so the resolver record names the v5 L2 address
 * + canonical rollup. Runs from `resolveOwnSipaAddress` BEFORE the exit resolves its SIPA
 * recipient — the record's l2Address is what the refund's SIPA binds to.
 *
 * Passkey-only: skipped (logged) under IS_TEST_ACCOUNT or when the account has no passkey (the
 * recipient gate then fails closed with the flip-registry remedy). The heavy collaborators
 * (manifest fetch, the update runner, the webauthn read) are injectable so the deps-assembly seam
 * is testable without live HTTP/RPC.
 */
import { http, createPublicClient, type Address, type Hex, type PublicClient } from "viem"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { AccountStorage, type WebAuthnData } from "@obsidion/front-core"

import { NETWORK } from "../config"
import type { FieldLike } from "../platform/oxide/oxideAccountKeys"
import { createOxideL1Reader } from "../platform/oxide/oxideRegistrationDeps"
import { loadOxideManifestTuple } from "../platform/oxide/loadOxideManifestTuple"
import { resolveOwnOxideAccount } from "../platform/oxide/ownRegistryRecord"
import type { OxideL1Reader } from "../platform/oxide/oxideRegistration"
import { makeOxideR1UserOpSigner } from "../platform/oxide/oxideR1UserOpSigner"
import { runOxideL2AddressUpdate } from "../platform/oxide/oxideL2AddressUpdate"
import { PasskeyAPIMobile } from "../platform/passkey/PasskeyAPIMobile"
import { AccountServiceClient } from "../platform/accountService/AccountServiceClient"
import { AccountServiceAttestClient } from "../platform/accountService/AccountServiceAttestClient"
import { AppAttestStorage } from "../platform/appAttest/AppAttestStorage"

export interface RegistryAddressUpdateDeps {
  accountServiceUrl: string
  accountServiceTestMode: boolean
  isTestAccount: boolean
  l1RpcUrl: string
  chain: PublicClient["chain"]
  /** The v5 account's L2 address (bytes32 hex) to write into the record. */
  l2Address: string
  /** The wallet master secret (Fr/FieldLike) — the bootstrap key + oxideAccount derive from it. */
  getSecretKey: () => Promise<FieldLike | undefined>
  // Injectable seams (defaulted for production; overridden in tests).
  loadTuple?: () => Promise<OxideEnvTuple>
  getWebAuthnData?: () => Promise<WebAuthnData | undefined>
  makeL1Reader?: (client: PublicClient) => OxideL1Reader
  resolveOwnAccount?: typeof resolveOwnOxideAccount
  runUpdate?: typeof runOxideL2AddressUpdate
}

/** Build the in-flow `updateRegistryAddress()` thunk. Returns a no-op-with-log under test mode. */
export function makeRegistryAddressUpdate(deps: RegistryAddressUpdateDeps): () => Promise<void> {
  const {
    accountServiceUrl,
    accountServiceTestMode,
    isTestAccount,
    l1RpcUrl,
    chain,
    l2Address,
    getSecretKey,
    loadTuple = loadOxideManifestTuple,
    getWebAuthnData = () => AccountStorage.get().getWebAuthnDataForCurrentAccount(),
    makeL1Reader = createOxideL1Reader,
    resolveOwnAccount = resolveOwnOxideAccount,
    runUpdate = runOxideL2AddressUpdate,
  } = deps

  return async () => {
    if (isTestAccount) {
      console.log("[MigrationAddressUpdate] test account — skipping registry address update")
      return
    }
    const webauthnData = await getWebAuthnData()
    if (!webauthnData) {
      console.warn("[MigrationAddressUpdate] no passkey on the current account — skipping")
      return
    }
    if (!accountServiceUrl) throw new Error("registry address update requires ACCOUNT_SERVICE_URL")

    // The overlay-applying loader: prod.json leaves entryPoint/ensDomain empty by design; a raw
    // extract here would fail (or target a zero entryPoint) on mainnet.
    const tuple = await loadTuple()
    if (!tuple.registry || !tuple.entryPoint) {
      throw new Error("registry address update: oxide manifest lacks registry/entryPoint")
    }
    if (!/^\d+$/.test(tuple.rollupVersion ?? "")) {
      throw new Error("registry address update: oxide manifest rollupVersion missing/non-numeric")
    }

    const client = createPublicClient({ chain, transport: http(l1RpcUrl) }) as PublicClient
    const l1 = makeL1Reader(client)
    // Mainnet ships no manifest accountFactory — the shared helper resolves the
    // self-deployed factory from the published address registry and predicts the
    // own 4337 account from the master secret.
    const oxideAccount = await resolveOwnAccount({
      network: NETWORK,
      tuple,
      client,
      getSecretKey,
    })

    const accountService = new AccountServiceClient(accountServiceUrl, {
      testMode: accountServiceTestMode,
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
      registry: tuple.registry as Address,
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
