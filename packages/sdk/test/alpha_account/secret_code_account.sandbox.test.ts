/**
 * ObsidionAccountSecretCodeTest against a local sandbox.
 *
 * The K256 passkey enrolls secret codes; an enrolled code then authorizes a fee-only payload.
 * Covers a second code, a wrong secret, a replay, an expiry, a witness stored under a different
 * message, removal, rotation, and the two-factor entrypoint.
 *
 * Run:
 *   pnpm test:sandbox test/alpha_account/secret_code_account.sandbox.test.ts
 */
import { beforeAll, describe, expect, it } from "vitest"
import type { Account } from "@aztec-labs/aztec.js/account"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Contract } from "@aztec-labs/aztec.js/contracts"
import { AccountFeePaymentMethodOptions } from "@aztec-labs/entrypoints/account"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { TxStatus } from "@aztec-labs/stdlib/tx"
import { AuthWitness } from "@aztec-labs/stdlib/auth-witness"
import { DEFAULT_CONTRACTS, getHardcodedArtifact, type ContractName } from "@obsidion/contracts"
import { getSponsoredFeePaymentMethod } from "../../src/feePaymentMethod/sponsored_fpc.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import {
  SecretCodeAlphaAuthProvider,
  TwoFactorAlphaAuthProvider,
} from "../../src/obsidion/alpha/auth/SecretCodeAlphaAuthProvider.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { createSecretCode, type SecretCode } from "../../src/obsidion/alpha/account/secretCode.js"
import type { AlphaAccountType } from "../../src/obsidion/ObsidionWallet.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { TIMEOUT } from "../utils/constants.js"
import { setupTest } from "../utils/helper.js"
import { getSandboxGasSettings, proveAndSendTxRequest } from "./helpers.js"

/** Real class at simulation time: secret-code validation emits a note and a nullifier. */
class SecretCodeTestWallet extends ObsidionWalletTest {
  protected override getAccountContractName(): ContractName {
    return DEFAULT_CONTRACTS.obsidionAccountSecretCodeTest
  }

  protected override addAccount(
    address: AztecAddress,
    account: Account,
    type: AlphaAccountType = "secret-code",
  ): void {
    super.addAccount(address, account, type)
  }
}

/** Stores its witness under a fixed hash, never the one the entrypoint computed. */
class MismatchedSecretCodeAuthProvider extends SecretCodeAlphaAuthProvider {
  override createAuthWit(): Promise<AuthWitness> {
    const wrong = new Fr(1n)
    return super.createAuthWit(wrong).then((witness) => new AuthWitness(wrong, witness.witness))
  }
}

const HOUR = 60n * 60n
const expiry = BigInt(Math.floor(Date.now() / 1000)) + HOUR

function mined(status: string | undefined) {
  expect([TxStatus.CHECKPOINTED, TxStatus.PROVEN]).toContain(status)
}

describe("ObsidionAccountSecretCode", () => {
  let wallet: SecretCodeTestWallet
  let account: ObsidionAccount
  let passkey: EcdsaK256AlphaAuthProvider
  let contract: Contract
  let first: SecretCode
  let second: SecretCode
  /** The code currently enrolled under id 1. Rotation replaces it. */
  let current: SecretCode

  beforeAll(async () => {
    const setup = await setupTest()
    wallet = new SecretCodeTestWallet(setup.wallet.pxe, setup.wallet.node, setup.wallet.networkId)

    const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
    passkey = new EcdsaK256AlphaAuthProvider(signingKey)
    account = await wallet.createObsidionAccount(Fr.random(), passkey)

    const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountSecretCodeTest)
    contract = await Contract.at(account.getAddress(), artifact, wallet)
  }, TIMEOUT)

  async function sendAsPasskey(method: string, args: Fr[]) {
    account.setAuthProvider(passkey)
    const sent = await contract.methods[method]!(...args).send({ from: account.getAddress() })
    mined(sent.receipt.status)
  }

  /** A fee-only payload signed by `code`. Same shape as the alpha replay test's sponsor call. */
  async function authorize(code: SecretCode, seconds = expiry) {
    account.setAuthProvider(
      new SecretCodeAlphaAuthProvider(code, await account.getPasskeySet(), seconds),
    )
    const fee = await getSponsoredFeePaymentMethod(wallet.pxe)
    const request = await account.createTxExecutionRequest(
      await fee.getExecutionPayload(),
      await getSandboxGasSettings(wallet.node),
      await wallet.getChainInfo(),
      {
        txNonce: Fr.random(),
        feePaymentMethodOptions: AccountFeePaymentMethodOptions.EXTERNAL,
      },
    )
    return proveAndSendTxRequest(wallet.pxe, wallet.node, request)
  }

  it(
    "enrolls two secret codes with the passkey",
    async () => {
      first = await createSecretCode(new Fr(1n), Fr.random())
      second = await createSecretCode(new Fr(2n), Fr.random())
      current = first
      await sendAsPasskey("enroll_secret_code", [first.id, first.commitment, first.salt])
      await sendAsPasskey("enroll_secret_code", [second.id, second.commitment, second.salt])
    },
    TIMEOUT,
  )

  it(
    "authorizes with an enrolled code",
    async () => {
      mined((await authorize(first)).status)
    },
    TIMEOUT,
  )

  it(
    "rejects a wrong secret",
    async () => {
      const wrong = await createSecretCode(first.id, Fr.random())
      await expect(authorize(wrong)).rejects.toThrow(/secret code does not match/)
    },
    TIMEOUT,
  )

  it(
    "rejects a replayed authorization",
    async () => {
      account.setAuthProvider(
        new SecretCodeAlphaAuthProvider(second, await account.getPasskeySet(), expiry),
      )
      const fee = await getSponsoredFeePaymentMethod(wallet.pxe)
      const payload = await fee.getExecutionPayload()
      const gas = await getSandboxGasSettings(wallet.node)
      const chain = await wallet.getChainInfo()
      const options = {
        txNonce: Fr.random(),
        feePaymentMethodOptions: AccountFeePaymentMethodOptions.EXTERNAL,
      }
      const build = () => account.createTxExecutionRequest(payload, gas, chain, options)

      mined((await proveAndSendTxRequest(wallet.pxe, wallet.node, await build())).status)
      await expect(proveAndSendTxRequest(wallet.pxe, wallet.node, await build())).rejects.toThrow(
        /nullifier/i,
      )
    },
    TIMEOUT * 2,
  )

  it(
    "rejects an expired authorization",
    async () => {
      await expect(authorize(second, 1n)).rejects.toThrow(/expir|timestamp/i)
    },
    TIMEOUT,
  )

  it(
    "rejects a witness bound to a different message",
    async () => {
      account.setAuthProvider(
        new MismatchedSecretCodeAuthProvider(second, await account.getPasskeySet(), expiry),
      )
      const fee = await getSponsoredFeePaymentMethod(wallet.pxe)
      const request = await account.createTxExecutionRequest(
        await fee.getExecutionPayload(),
        await getSandboxGasSettings(wallet.node),
        await wallet.getChainInfo(),
        {
          txNonce: Fr.random(),
          feePaymentMethodOptions: AccountFeePaymentMethodOptions.EXTERNAL,
        },
      )
      await expect(proveAndSendTxRequest(wallet.pxe, wallet.node, request)).rejects.toThrow(
        /witness/i,
      )
    },
    TIMEOUT,
  )

  it(
    "rejects a removed code, and a secret its rotation replaced",
    async () => {
      await sendAsPasskey("remove_secret_code", [second.id])
      await expect(authorize(second)).rejects.toThrow(/secret code is removed/)

      const rotated = await createSecretCode(first.id, Fr.random())
      await sendAsPasskey("rotate_secret_code", [rotated.id, rotated.commitment, rotated.salt])
      await expect(authorize(first)).rejects.toThrow(/secret code does not match/)
      mined((await authorize(rotated)).status)
      current = rotated
    },
    TIMEOUT * 2,
  )

  it(
    "authorizes when the passkey and the enrolled code both sign",
    async () => {
      account.setAuthProvider(new TwoFactorAlphaAuthProvider(passkey, current, expiry))
      const fee = await getSponsoredFeePaymentMethod(wallet.pxe)
      const request = await account.createTxExecutionRequest(
        await fee.getExecutionPayload(),
        await getSandboxGasSettings(wallet.node),
        await wallet.getChainInfo(),
        {
          txNonce: Fr.random(),
          feePaymentMethodOptions: AccountFeePaymentMethodOptions.EXTERNAL,
        },
      )
      mined((await proveAndSendTxRequest(wallet.pxe, wallet.node, request)).status)
    },
    TIMEOUT,
  )

  it(
    "rejects two-factor authorization with the wrong code",
    async () => {
      const wrong = await createSecretCode(current.id, Fr.random())
      account.setAuthProvider(new TwoFactorAlphaAuthProvider(passkey, wrong, expiry))
      const fee = await getSponsoredFeePaymentMethod(wallet.pxe)
      const request = await account.createTxExecutionRequest(
        await fee.getExecutionPayload(),
        await getSandboxGasSettings(wallet.node),
        await wallet.getChainInfo(),
        {
          txNonce: Fr.random(),
          feePaymentMethodOptions: AccountFeePaymentMethodOptions.EXTERNAL,
        },
      )
      await expect(proveAndSendTxRequest(wallet.pxe, wallet.node, request)).rejects.toThrow(
        /secret code does not match/,
      )
    },
    TIMEOUT,
  )
})
