/**
 * Recovery entrypoint test.
 *
 * Scenario:
 * 1. Create an alpha account, initialize it (first tx).
 * 2. Simulate losing the passkey — create a NEW signing key.
 * 3. Call `recover_account` from a DIFFERENT account (deployer), passing
 *    the master secret key-derived Grumpkin keys + the new passkey.
 * 4. Verify the new key is enabled by sending a tx with the new auth provider.
 *
 * Failure cases verify that wrong ovsk, tsk, npk, ivpk, and partial address
 * all cause the recovery to fail with an address mismatch.
 *
 * Run:
 *   pnpm test test/alpha_account/recovery.test.ts
 */
import { beforeAll, it, describe, expect } from "vitest"
import { BaseAccount } from "@aztec/aztec.js/account"
import { Fr } from "@aztec/aztec.js/fields"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { TxStatus } from "@aztec/stdlib/tx"
import { Contract } from "@aztec/aztec.js/contracts"
import { deriveKeys, deriveMasterOutgoingViewingSecretKey } from "@aztec/stdlib/keys"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { DomainSeparator } from "@aztec/constants"
import { computePartialAddress, getContractInstanceFromInstantiationParams } from "@aztec/stdlib/contract"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"

import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { TokenContract } from "../../src/artifacts/index.js"
import { TIMEOUT, deployTestToken } from "../utils/index.js"
import { setupTest } from "../utils/helper.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { DEFAULT_ACCOUNT_SALT } from "../../src/obsidion/alpha/account/ObsidionAccountContractManager.js"
import { ContractService } from "../../src/services/contractService/index.js"
import { DEFAULT_CONTRACTS } from "../../src/services/contractService/constants.js"

let obsidionWallet: ObsidionWalletTest
let deployer: BaseAccount

beforeAll(async () => {
  const { wallet, accounts } = await setupTest(false)
  obsidionWallet = wallet
  deployer = accounts[0]
}, TIMEOUT)

// Shared state: created once, reused across all tests in this file
let alphaAccount: ObsidionAccount
let secretKey: Fr
let tokenContract: TokenContract
let accountContract: Contract
let validRecoveryParams: {
  ovskHi: Fr
  ovskLo: Fr
  tskHi: Fr
  tskLo: Fr
  npkX: Fr
  npkY: Fr
  ivpkX: Fr
  ivpkY: Fr
  partialAddress: Fr
}

// ============================================================================
// Setup: create and initialize an alpha account once for all tests
// ============================================================================
describe("Alpha Account: recover_account", () => {
  it(
    "setup: create and initialize alpha account",
    async () => {
      const originalSigningKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
      const originalAuthProvider = new EcdsaK256AlphaAuthProvider(originalSigningKey)
      secretKey = Fr.random()

      alphaAccount = await obsidionWallet.createObsidionAccount(secretKey, originalAuthProvider)

      // Fund the account
      const tokenResult = await deployTestToken(
        obsidionWallet,
        deployer.getAddress(),
        alphaAccount.getAddress(),
        BigInt(10e18),
      )
      tokenContract = tokenResult.contract as TokenContract

      // First tx to initialize (goes through entrypoint_setup)
      const tx1 = await tokenContract.methods
        .transfer_private_to_private(alphaAccount.getAddress(), await AztecAddress.random(), 1e18, 0)
        .send({ from: alphaAccount.getAddress() })
      expect(tx1.receipt.status).toBe(TxStatus.CHECKPOINTED)


      // Pre-compute valid recovery params for reuse
      const keys = await deriveKeys(secretKey)
      const ovsk = deriveMasterOutgoingViewingSecretKey(secretKey)
      const tsk = sha512ToGrumpkinScalar([secretKey, DomainSeparator.TSK_M])
      const npk = keys.publicKeys.masterNullifierPublicKey
      const ivpk = keys.publicKeys.masterIncomingViewingPublicKey

      const accountArtifact = await ContractService.getInstance().getArtifactForContract(
        DEFAULT_CONTRACTS.obsidionAccountAlphaTest,
      )
      const contractInstance = await getContractInstanceFromInstantiationParams(accountArtifact, {
        salt: DEFAULT_ACCOUNT_SALT,
        publicKeys: keys.publicKeys,
      })
      const partialAddress = await computePartialAddress(contractInstance)

      validRecoveryParams = {
        ovskHi: ovsk.hi,
        ovskLo: ovsk.lo,
        tskHi: tsk.hi,
        tskLo: tsk.lo,
        npkX: npk.x,
        npkY: npk.y,
        ivpkX: ivpk.x,
        ivpkY: ivpk.y,
        partialAddress,
      }

      accountContract = Contract.at(alphaAccount.getAddress(), accountArtifact, obsidionWallet)
    },
    TIMEOUT,
  )

  // ============================================================================
  // Failure cases
  // ============================================================================

  it(
    "should reject recovery with wrong ovsk",
    async () => {
      const newAuthProvider = new EcdsaK256AlphaAuthProvider(
        new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
      )
      const [newPubKeyX, newPubKeyY] = await newAuthProvider.getPubkeys()

      const wrongOvsk = GrumpkinScalar.random()

      await expect(
        accountContract.methods
          .recover_account(
            wrongOvsk.hi,
            wrongOvsk.lo,
            validRecoveryParams.tskHi,
            validRecoveryParams.tskLo,
            validRecoveryParams.npkX,
            validRecoveryParams.npkY,
            validRecoveryParams.ivpkX,
            validRecoveryParams.ivpkY,
            validRecoveryParams.partialAddress,
            Array.from(newPubKeyX),
            Array.from(newPubKeyY),
          )
          .send({ from: deployer.getAddress() }),
      ).rejects.toThrow()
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

      const wrongTsk = GrumpkinScalar.random()

      await expect(
        accountContract.methods
          .recover_account(
            validRecoveryParams.ovskHi,
            validRecoveryParams.ovskLo,
            wrongTsk.hi,
            wrongTsk.lo,
            validRecoveryParams.npkX,
            validRecoveryParams.npkY,
            validRecoveryParams.ivpkX,
            validRecoveryParams.ivpkY,
            validRecoveryParams.partialAddress,
            Array.from(newPubKeyX),
            Array.from(newPubKeyY),
          )
          .send({ from: deployer.getAddress() }),
      ).rejects.toThrow()
    },
    TIMEOUT,
  )

  it(
    "should reject recovery with wrong npk_m (nullifier public key)",
    async () => {
      const newAuthProvider = new EcdsaK256AlphaAuthProvider(
        new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
      )
      const [newPubKeyX, newPubKeyY] = await newAuthProvider.getPubkeys()

      // Use npk from a different secret key
      const wrongKeys = await deriveKeys(Fr.random())
      const wrongNpk = wrongKeys.publicKeys.masterNullifierPublicKey

      await expect(
        accountContract.methods
          .recover_account(
            validRecoveryParams.ovskHi,
            validRecoveryParams.ovskLo,
            validRecoveryParams.tskHi,
            validRecoveryParams.tskLo,
            wrongNpk.x,
            wrongNpk.y,
            validRecoveryParams.ivpkX,
            validRecoveryParams.ivpkY,
            validRecoveryParams.partialAddress,
            Array.from(newPubKeyX),
            Array.from(newPubKeyY),
          )
          .send({ from: deployer.getAddress() }),
      ).rejects.toThrow()
    },
    TIMEOUT,
  )

  it(
    "should reject recovery with wrong ivpk_m (incoming viewing public key)",
    async () => {
      const newAuthProvider = new EcdsaK256AlphaAuthProvider(
        new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
      )
      const [newPubKeyX, newPubKeyY] = await newAuthProvider.getPubkeys()

      const wrongKeys = await deriveKeys(Fr.random())
      const wrongIvpk = wrongKeys.publicKeys.masterIncomingViewingPublicKey

      await expect(
        accountContract.methods
          .recover_account(
            validRecoveryParams.ovskHi,
            validRecoveryParams.ovskLo,
            validRecoveryParams.tskHi,
            validRecoveryParams.tskLo,
            validRecoveryParams.npkX,
            validRecoveryParams.npkY,
            wrongIvpk.x,
            wrongIvpk.y,
            validRecoveryParams.partialAddress,
            Array.from(newPubKeyX),
            Array.from(newPubKeyY),
          )
          .send({ from: deployer.getAddress() }),
      ).rejects.toThrow()
    },
    TIMEOUT,
  )

  it(
    "should reject recovery with wrong partial address",
    async () => {
      const newAuthProvider = new EcdsaK256AlphaAuthProvider(
        new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer(),
      )
      const [newPubKeyX, newPubKeyY] = await newAuthProvider.getPubkeys()

      const wrongPartialAddress = Fr.random()

      await expect(
        accountContract.methods
          .recover_account(
            validRecoveryParams.ovskHi,
            validRecoveryParams.ovskLo,
            validRecoveryParams.tskHi,
            validRecoveryParams.tskLo,
            validRecoveryParams.npkX,
            validRecoveryParams.npkY,
            validRecoveryParams.ivpkX,
            validRecoveryParams.ivpkY,
            wrongPartialAddress,
            Array.from(newPubKeyX),
            Array.from(newPubKeyY),
          )
          .send({ from: deployer.getAddress() }),
      ).rejects.toThrow()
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

      // Derive everything from a wrong master secret
      const wrongSecret = Fr.random()
      const wrongKeys = await deriveKeys(wrongSecret)
      const wrongOvsk = deriveMasterOutgoingViewingSecretKey(wrongSecret)
      const wrongTsk = sha512ToGrumpkinScalar([wrongSecret, DomainSeparator.TSK_M])
      const wrongNpk = wrongKeys.publicKeys.masterNullifierPublicKey
      const wrongIvpk = wrongKeys.publicKeys.masterIncomingViewingPublicKey

      await expect(
        accountContract.methods
          .recover_account(
            wrongOvsk.hi,
            wrongOvsk.lo,
            wrongTsk.hi,
            wrongTsk.lo,
            wrongNpk.x,
            wrongNpk.y,
            wrongIvpk.x,
            wrongIvpk.y,
            validRecoveryParams.partialAddress,
            Array.from(newPubKeyX),
            Array.from(newPubKeyY),
          )
          .send({ from: deployer.getAddress() }),
      ).rejects.toThrow()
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

      const recoverTx = await accountContract.methods
        .recover_account(
          validRecoveryParams.ovskHi,
          validRecoveryParams.ovskLo,
          validRecoveryParams.tskHi,
          validRecoveryParams.tskLo,
          validRecoveryParams.npkX,
          validRecoveryParams.npkY,
          validRecoveryParams.ivpkX,
          validRecoveryParams.ivpkY,
          validRecoveryParams.partialAddress,
          Array.from(newPubKeyX),
          Array.from(newPubKeyY),
        )
        .send({ from: deployer.getAddress() })

      expect(recoverTx.receipt.status).toBe(TxStatus.CHECKPOINTED)

      // Verify: switch to new auth provider and send a tx
      alphaAccount.setAuthProvider(newAuthProvider)

      const tx = await tokenContract.methods
        .transfer_private_to_private(alphaAccount.getAddress(), await AztecAddress.random(), 1e18, 0)
        .send({ from: alphaAccount.getAddress() })
      expect(tx.receipt.status).toBe(TxStatus.CHECKPOINTED)
    },
    TIMEOUT,
  )
})
