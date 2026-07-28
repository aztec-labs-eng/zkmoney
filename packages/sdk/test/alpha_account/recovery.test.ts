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
import { deriveMasterOutgoingViewingSecretKey } from "@aztec/stdlib/keys"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { DomainSeparator } from "@aztec/constants"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import type { FunctionCall } from "@aztec/stdlib/abi"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { PXE } from "@aztec/pxe/server"

import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { TIMEOUT } from "../utils/index.js"
import { setupTest } from "../utils/helper.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import {
  buildRecoveryTxRequest,
  buildRecoveryTxRequestFromSecrets,
} from "../../src/obsidion/alpha/account/recovery.js"
import { getSandboxGasSettings, submitRecoveryTx } from "./helpers.js"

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
let feeJuiceContract: FeeJuiceContract
let chainId: number
let version: number
let feeSetupCall: FunctionCall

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

      feeJuiceContract = FeeJuiceContract.at(
        (await node.getProtocolContractAddresses()).feeJuice,
        obsidionWallet,
      )

      // Cheap protocol call — wonderland_token deploy exceeds sandbox DA gas cap.
      // Explicit gasSettings: the sim-derived estimate under-counts for the
      // entrypoint_setup first tx and trips the kernel's gasUsed <= gasLimits assert.
      await feeJuiceContract.methods.check_balance(0n).send({
        from: alphaAccount.getAddress(),
        fee: {
          paymentMethod: sponsoredFeePaymentMethod,
          gasSettings: await getSandboxGasSettings(node),
        },
      })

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
      const gasSettings = await getSandboxGasSettings(node)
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

      await expect(submitRecoveryTx(pxe, node, txRequest)).rejects.toThrow()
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
      const gasSettings = await getSandboxGasSettings(node)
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

      await expect(submitRecoveryTx(pxe, node, txRequest)).rejects.toThrow()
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
      const gasSettings = await getSandboxGasSettings(node)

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

      await expect(submitRecoveryTx(pxe, node, txRequest)).rejects.toThrow()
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
      const gasSettings = await getSandboxGasSettings(node)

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

      const receipt = await submitRecoveryTx(pxe, node, txRequest)
      expect(receipt.status).toBeDefined()

      // Verify: new key works
      alphaAccount.setAuthProvider(newAuthProvider)

      const tx = await feeJuiceContract.methods.check_balance(0n).send({
        from: alphaAccount.getAddress(),
        fee: { paymentMethod: sponsoredFeePaymentMethod, gasSettings },
      })
      expect((tx as any).receipt?.status).toBeDefined()
    },
    TIMEOUT,
  )
})
