/**
 * Testnet harness for U18 SDK E2E gates.
 *
 * Mirrors the sandbox `setupTest` but targets the public Aztec testnet
 * (URL pinned in `@obsidion/core/constants`) and pays fees via Obsidion's
 * own `sponsorFPC` (resolved through the address-registry server) so the
 * test account does NOT need pre-funded fee juice. We deliberately do
 * NOT use the upstream Aztec `SponsoredFPC` — that's a separate FPC with
 * its own balance/allowlist semantics.
 *
 * Default behavior:
 *   - Connects to `TESTNET_NODE_URL` from `@obsidion/core/constants`
 *     (https://rpc.testnet.aztec-labs.com).
 *   - Generates a fresh K256 signing key + secret key per process via
 *     `Fr.random()` — no operator setup.
 *   - Resolves Obsidion's `sponsorFPC` via the local address-registry
 *     (http://localhost:8082/addresses) and registers it in PXE so the
 *     fee call decodes against the right contract class.
 *   - The account is auto-deployed via the sponsor FPC + entrypoint_setup
 *     on its first tx.
 *
 * Pre-req: run the address-registry server locally first:
 *   pnpm --prefix packages/backend/address-registry start
 *
 * Optional env:
 *   TESTNET_NODE_URL_OVERRIDE        — point at a fork / staging.
 *   TESTNET_ADDRESS_REGISTRY_URL     — override the registry endpoint.
 *   TESTNET_SKIP=1                   — skip every testnet suite.
 */
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import { type AztecAddress } from "@aztec/stdlib/aztec-address"
import { GasSettings } from "@aztec/stdlib/gas"
import { deriveMasterOutgoingViewingSecretKey } from "@aztec/stdlib/keys"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { DomainSeparator } from "@aztec/constants"
import { TESTNET_NODE_URL, SERVICE_PORTS, DEFAULT_CONTRACTS } from "@obsidion/core/constants"

import {
  CONTRACT_SERVICE_VERSION,
  ContractService,
  EcdsaK256AlphaAuthProvider,
  Network,
  NodeContractServiceStorage,
  ObsidionAccount,
  ObsidionFeeJuicePaymentMethod,
} from "../../src/index.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import type { MasterKeyProvider } from "../../src/obsidion/cancel/buildCancelTxRequest.js"

export interface TestnetSetupResult {
  wallet: ObsidionWalletTest
  account: ObsidionAccount
  fromAddress: AztecAddress
  secretKey: Fr
  authProvider: EcdsaK256AlphaAuthProvider
  /** Obsidion sponsorFPC payment method, ready to thread through fee opts. */
  sponsoredFeePaymentMethod: ObsidionFeeJuicePaymentMethod
  /** Obsidion sponsorFPC contract address, resolved from the address registry. */
  sponsorFpcAddress: AztecAddress
  masterKeyProvider: MasterKeyProvider
  teardown: () => Promise<void>
}

/**
 * Build a `MasterKeyProvider` from the alpha account's secret key.
 * Mirrors the derivation in `buildRecoveryTxRequest` (see
 * `packages/sdk/src/obsidion/alpha/account/recovery.ts`):
 *   ovsk = deriveMasterOutgoingViewingSecretKey(secretKey)
 *   tsk  = sha512ToGrumpkinScalar([secretKey, DomainSeparator.TSK_M])
 */
function makeMasterKeyProviderFromSecret(secretKey: Fr): MasterKeyProvider {
  const ovsk = deriveMasterOutgoingViewingSecretKey(secretKey)
  const tsk = sha512ToGrumpkinScalar([secretKey, DomainSeparator.TSK_M])
  return {
    async getOvsk() {
      return { hi: ovsk.hi, lo: ovsk.lo }
    },
    async getTsk() {
      return { hi: tsk.hi, lo: tsk.lo }
    },
  }
}

export async function setupTestnet(): Promise<TestnetSetupResult> {
  const nodeUrl = process.env.TESTNET_NODE_URL_OVERRIDE ?? TESTNET_NODE_URL
  const addressRegistryURL =
    process.env.TESTNET_ADDRESS_REGISTRY_URL ??
    `http://localhost:${SERVICE_PORTS.addressRegistry}/addresses`
  console.log(`[setupTestnet] node: ${nodeUrl}`)
  console.log(`[setupTestnet] address registry: ${addressRegistryURL}`)

  const node = createAztecNodeClient(nodeUrl)
  const wallet = await ObsidionWalletTest.create(node)

  // ContractService must be initialized BEFORE createObsidionAccount.
  // Point the registry URL at the local address-registry server so we
  // resolve the Obsidion sponsorFPC deployment (rather than the upstream
  // Aztec SponsoredFPC, which is a different contract).
  ContractService.resetInstance()
  const storage = new NodeContractServiceStorage(
    CONTRACT_SERVICE_VERSION,
    Network.TESTNET,
  )
  // useHardcodedArtifact: ObsidionWalletTest pulls ObsidionAccountAlphaTest
  // (a TEST-only artifact) which is not registered on the testnet address
  // registry. Use the bundled local artifact instead.
  const contractService = ContractService.getInstance(
    storage,
    wallet.node,
    wallet.pxe,
    Network.TESTNET,
    {
      useHardcodedArtifact: true,
      useLocalArtifactForToken: true,
    },
    addressRegistryURL,
  )

  // Resolve the Obsidion sponsorFPC address from the registry, then
  // register the contract instance + artifact in PXE so fee-method calls
  // decode against the right contract class.
  await contractService.registerContractWithName(DEFAULT_CONTRACTS.sponsorFPC)
  const sponsorFpcAddress = await contractService.getContractAddress(
    DEFAULT_CONTRACTS.sponsorFPC,
  )
  if (!sponsorFpcAddress) {
    throw new Error(
      `[setupTestnet] sponsorFPC not found in address registry at ${addressRegistryURL}`,
    )
  }
  console.log(`[setupTestnet] sponsorFPC: ${sponsorFpcAddress.toString()}`)

  // Build the Obsidion sponsorFPC payment method. Selector is
  // `fee_entrypoint_private(u128, Field)` per
  // `packages/contracts/contracts/fee_paying/sponsor_fpc/src/main.nr`.
  // gasSettings: scale current min fees just like ObsidionWallet does
  // internally (see getGasSettings — protected, so we mirror the math).
  const minFees = await wallet.node.getCurrentMinFees()
  const maxFeesPerGas = minFees.mul(2n) // FEE_MULTIPLIER
  const gasSettings = GasSettings.fallback({ maxFeesPerGas })
  const sponsoredFeePaymentMethod = new ObsidionFeeJuicePaymentMethod(
    sponsorFpcAddress,
    gasSettings,
  )

  // Fresh K256 signing key + Aztec secret key. No env, no pre-funding.
  const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
  const secretKey = Fr.random()
  const authProvider = new EcdsaK256AlphaAuthProvider(signingKey)
  console.log("[setupTestnet] generated fresh keys")

  const account = await wallet.createObsidionAccount(secretKey, authProvider)
  const fromAddress = account.getAddress()
  console.log(`[setupTestnet] alpha account: ${fromAddress.toString()}`)

  const masterKeyProvider = makeMasterKeyProviderFromSecret(secretKey)

  return {
    wallet,
    account,
    fromAddress,
    secretKey,
    authProvider,
    sponsoredFeePaymentMethod,
    sponsorFpcAddress,
    masterKeyProvider,
    teardown: async () => {
      // ObsidionWalletTest doesn't expose an explicit close — leave for
      // process exit. The PXE store lives in-memory.
    },
  }
}

/**
 * Skip-gate for the testnet suite. The testnet URL is pinned in
 * `@obsidion/core/constants`; the only opt-out is the explicit
 * `TESTNET_SKIP=1` flag (intended for CI).
 */
export function skipUnlessTestnet(): boolean {
  return process.env.TESTNET_SKIP === "1"
}
