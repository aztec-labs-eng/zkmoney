/**
 * Testnet harness for U18 SDK E2E gates.
 *
 * Mirrors the sandbox `setupTest` but targets the Aztec public testnet
 * (URL pinned in `@obsidion/core/constants`) and pays fees via the
 * deployed `SponsoredFPC` so the test account does NOT need pre-funded
 * fee juice.
 *
 * Default behavior:
 *   - Connects to `TESTNET_NODE_URL` from `@obsidion/core/constants`
 *     (https://rpc.testnet.aztec-labs.com).
 *   - Generates a fresh K256 signing key + secret key per process via
 *     `Fr.random()` — no operator setup. Returns the alpha
 *     `ObsidionAccount` and a `MasterKeyProvider` ready for proveCancel.
 *   - The account is auto-deployed via SponsoredFPC + entrypoint_setup
 *     on its first tx.
 *
 * Optional env:
 *   TESTNET_NODE_URL_OVERRIDE  — point at a fork / staging.
 *   TESTNET_SKIP=1             — skip every testnet suite.
 */
import { createAztecNodeClient } from "@aztec/aztec.js/node"
import { Fr } from "@aztec/aztec.js/fields"
import { type AztecAddress } from "@aztec/stdlib/aztec-address"
import {
  type SponsoredFeePaymentMethod,
} from "@aztec/aztec.js/fee"
import { SponsoredFPCContractArtifact } from "@aztec/noir-contracts.js/SponsoredFPC"
import { deriveMasterOutgoingViewingSecretKey } from "@aztec/stdlib/keys"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { DomainSeparator } from "@aztec/constants"
import { TESTNET_NODE_URL } from "@obsidion/core/constants"

import {
  CONTRACT_SERVICE_VERSION,
  ContractService,
  EcdsaK256AlphaAuthProvider,
  Network,
  NodeContractServiceStorage,
  ObsidionAccount,
  getSponsoredFPCInstance,
  getSponsoredFeePaymentMethod,
} from "../../src/index.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import type { MasterKeyProvider } from "../../src/obsidion/cancel/buildCancelTxRequest.js"

export interface TestnetSetupResult {
  wallet: ObsidionWalletTest
  account: ObsidionAccount
  fromAddress: AztecAddress
  secretKey: Fr
  authProvider: EcdsaK256AlphaAuthProvider
  sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
  masterKeyProvider: MasterKeyProvider
  teardown: () => Promise<void>
}

/**
 * Build a `MasterKeyProvider` from the alpha account's secret key.
 * Mirrors the derivation in `buildRecoveryTxRequest` (see
 * `packages/sdk/src/obsidion/alpha/account/recovery.ts:38-39`):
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
  console.log(`[setupTestnet] connecting to ${nodeUrl}`)

  const node = createAztecNodeClient(nodeUrl)
  const wallet = await ObsidionWalletTest.create(node)

  // ContractService must be initialized BEFORE createObsidionAccount
  // (the wallet calls getAccountArtifact through the singleton). Mirror
  // the sandbox helper but pin Network.TESTNET.
  ContractService.resetInstance()
  const storage = new NodeContractServiceStorage(
    CONTRACT_SERVICE_VERSION,
    Network.TESTNET,
  )
  // useHardcodedArtifact: ObsidionWalletTest pulls ObsidionAccountAlphaTest
  // (a TEST-only artifact) which is not deployed/registered on testnet.
  // Use the bundled local artifact instead of going through the registry.
  ContractService.getInstance(storage, wallet.node, wallet.pxe, Network.TESTNET, {
    useHardcodedArtifact: true,
    useLocalArtifactForToken: true,
  })

  // Register SponsoredFPC artifact so the PXE understands fee-method calls
  // against it. The instance is the canonical sponsored.aztec.
  const sponsoredFPCInstance = await getSponsoredFPCInstance()
  console.log(
    `[setupTestnet] registering SponsoredFPC at ${sponsoredFPCInstance.address}`,
  )
  await wallet.pxe.registerContract({
    instance: sponsoredFPCInstance,
    artifact: SponsoredFPCContractArtifact,
  })
  const sponsoredFeePaymentMethod = await getSponsoredFeePaymentMethod(wallet.pxe)

  // Fresh K256 signing key + Aztec secret key. No env, no pre-funding.
  const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
  const secretKey = Fr.random()
  const authProvider = new EcdsaK256AlphaAuthProvider(signingKey)
  console.log("[setupTestnet] generated fresh keys")

  const account = await wallet.createObsidionAccount(secretKey, authProvider)
  const fromAddress = account.getAddress()
  console.log(`[setupTestnet] alpha account address: ${fromAddress}`)

  const masterKeyProvider = makeMasterKeyProviderFromSecret(secretKey)

  return {
    wallet,
    account,
    fromAddress,
    secretKey,
    authProvider,
    sponsoredFeePaymentMethod,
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
