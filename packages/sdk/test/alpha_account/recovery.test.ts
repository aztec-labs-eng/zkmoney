/**
 * Recovery entrypoint test.
 *
 * Tests both `recover_account` (initialized) and `recover_account_setup` (uninitialized).
 * Uses oracle-based key fetching — no npk/ivpk/partial_address params needed.
 *
 * Run:
 *   pnpm test test/alpha_account/recovery.test.ts
 */
import { beforeAll, it, describe, expect } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxStatus, TxExecutionRequest } from "@aztec/stdlib/tx"
import { waitForTx } from "@aztec/aztec.js/node"
import { proveTxWithProgress } from "../../src/obsidion/proving-progress-helpers.js"
import { deriveMasterOutgoingViewingSecretKey } from "@aztec/stdlib/keys"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { DomainSeparator } from "@aztec/constants"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { GasSettings } from "@aztec/stdlib/gas"
import type { FunctionCall } from "@aztec/stdlib/abi"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { PXE } from "@aztec/pxe/server"

import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { TokenContract } from "@obsidion/contracts"
import { TIMEOUT, deployTestToken } from "../utils/index.js"
import { setupTest } from "../utils/helper.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import {
  buildRecoveryTxRequest,
  buildRecoveryTxRequestFromSecrets,
} from "../../src/obsidion/alpha/account/recovery.js"

let obsidionWallet: ObsidionWalletTest
let deployer: BaseAccount
let node: AztecNode
let pxe: PXE
let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod

beforeAll(async () => {
  const setup = await setupTest()
  obsidionWallet = setup.wallet
  deployer = setup.accounts[0]
  node = setup.node
  pxe = setup.pxe
  sponsoredFeePaymentMethod = setup.sponsoredFeePaymentMethod
}, TIMEOUT)

// Shared state
let alphaAccount: ObsidionAccount
let secretKey: Fr
let tokenContract: TokenContract
let chainId: number
let version: number
let feeSetupCall: FunctionCall

// ============================================================================
// Helpers
// ============================================================================

async function getGasSettings(): Promise<GasSettings> {
  const fees = await node.getCurrentMinFees()
  return GasSettings.fallback({ maxFeesPerGas: fees })
}

async function submitRecoveryTx(txRequest: TxExecutionRequest) {
  // `sync: true` — this helper proves outside `wallet.sendTx`, so the prove
  // owns its own sync: the recovery circuit reads the account's settled
  // init nullifier, which needs a fresh anchor block.
  const provenTx = await proveTxWithProgress(
    pxe,
    txRequest,
    {
      scopes: [txRequest.origin],
      senderForTags: txRequest.origin,
    },
    { sync: true },
  )
  const tx = await provenTx.toTx()
  const txHash = tx.getTxHash()
  await node.sendTx(tx)
  return waitForTx(node, txHash)
}

// ============================================================================
// Setup: create and initialize an alpha account once for all tests
// ============================================================================
describe("Alpha Account: recover_account (self-service entrypoint)", () => {
  it(
    "setup: create and initialize alpha account",
    async () => {
      const originalSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
      const originalAuthProvider = new EcdsaK256AlphaAuthProvider(originalSigningKey)
      secretKey = Fr.random()

      alphaAccount = await obsidionWallet.createObsidionAccount(secretKey, originalAuthProvider)

      // Deploy token (no mint needed — 0 amount transfer just triggers entrypoint_setup)
      const tokenResult = await deployTestToken(
        obsidionWallet,
        deployer.getAddress(),
        deployer.getAddress(),
        alphaAccount.getAddress(),
        0n,
      )
      tokenContract = tokenResult.contract as TokenContract

      // First tx to initialize (goes through entrypoint_setup)
      await tokenContract.methods
        .transfer_private_to_private(alphaAccount.getAddress(), deployer.getAddress(), 0, 0)
        .send({ from: alphaAccount.getAddress() })

      // Capture chain info
      const nodeInfo = await node.getNodeInfo()
      chainId = nodeInfo.l1ChainId
      version = nodeInfo.rollupVersion

      // Get SponsoredFPC fee call
      feeSetupCall = (await sponsoredFeePaymentMethod.getExecutionPayload()).calls[0]
    },
    TIMEOUT,
  )

  // ============================================================================
  // Failure cases — wrong secret keys
  // ============================================================================

  it(
    "should reject recovery with wrong ovsk",
    async () => {
      const newAuthProvider = new EcdsaK256AlphaAuthProvider(
        new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
      )
      const [newPubKeyX, newPubKeyY] = await newAuthProvider.getPubkeys()
      const gasSettings = await getGasSettings()
      const wrongOvsk = GrumpkinScalar.random()
      const tsk = sha512ToGrumpkinScalar([secretKey, DomainSeparator.TSK_M])

      const txRequest = await buildRecoveryTxRequestFromSecrets(
        alphaAccount.getAddress(),
        wrongOvsk.hi,
        wrongOvsk.lo,
        tsk.hi,
        tsk.lo,
        newPubKeyX,
        newPubKeyY,
        gasSettings,
        chainId,
        version,
        0,
        feeSetupCall,
      )

      await expect(submitRecoveryTx(txRequest)).rejects.toThrow()
    },
    TIMEOUT,
  )

  it(
    "should reject recovery with wrong tsk",
    async () => {
      const newAuthProvider = new EcdsaK256AlphaAuthProvider(
        new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
      )
      const [newPubKeyX, newPubKeyY] = await newAuthProvider.getPubkeys()
      const gasSettings = await getGasSettings()
      const ovsk = deriveMasterOutgoingViewingSecretKey(secretKey)
      const wrongTsk = GrumpkinScalar.random()

      const txRequest = await buildRecoveryTxRequestFromSecrets(
        alphaAccount.getAddress(),
        ovsk.hi,
        ovsk.lo,
        wrongTsk.hi,
        wrongTsk.lo,
        newPubKeyX,
        newPubKeyY,
        gasSettings,
        chainId,
        version,
        0,
        feeSetupCall,
      )

      await expect(submitRecoveryTx(txRequest)).rejects.toThrow()
    },
    TIMEOUT,
  )

  it(
    "should reject recovery with completely wrong secret key",
    async () => {
      const newAuthProvider = new EcdsaK256AlphaAuthProvider(
        new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
      )
      const [newPubKeyX, newPubKeyY] = await newAuthProvider.getPubkeys()
      const gasSettings = await getGasSettings()

      // Derive from wrong master secret
      const wrongSecret = Fr.random()
      const wrongOvsk = deriveMasterOutgoingViewingSecretKey(wrongSecret)
      const wrongTsk = sha512ToGrumpkinScalar([wrongSecret, DomainSeparator.TSK_M])

      const txRequest = await buildRecoveryTxRequestFromSecrets(
        alphaAccount.getAddress(),
        wrongOvsk.hi,
        wrongOvsk.lo,
        wrongTsk.hi,
        wrongTsk.lo,
        newPubKeyX,
        newPubKeyY,
        gasSettings,
        chainId,
        version,
        0,
        feeSetupCall,
      )

      await expect(submitRecoveryTx(txRequest)).rejects.toThrow()
    },
    TIMEOUT,
  )

  // ============================================================================
  // Happy path
  // ============================================================================

  it(
    "should recover account with correct master secret key and enable new passkey",
    async () => {
      const newSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
      const newAuthProvider = new EcdsaK256AlphaAuthProvider(newSigningKey)
      const [newPubKeyX, newPubKeyY] = await newAuthProvider.getPubkeys()
      const gasSettings = await getGasSettings()

      // Build self-service recovery TxExecutionRequest
      const txRequest = await buildRecoveryTxRequest(
        alphaAccount.getAddress(),
        secretKey,
        newPubKeyX,
        newPubKeyY,
        gasSettings,
        chainId,
        version,
        0,
        feeSetupCall,
      )

      const receipt = await submitRecoveryTx(txRequest)
      expect(receipt.status).toBeDefined()

      // Verify: new key works
      alphaAccount.setAuthProvider(newAuthProvider)

      const tx = await tokenContract.methods
        .transfer_private_to_private(alphaAccount.getAddress(), await AztecAddress.random(), 0, 0)
        .send({ from: alphaAccount.getAddress() })
      expect((tx as any).receipt?.status).toBeDefined()
    },
    TIMEOUT,
  )
})
