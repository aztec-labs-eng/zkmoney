/**
 * `entrypoint_cancel` master-key check against a real PXE.
 *
 * Cancel authenticates by master-key knowledge: the circuit derives ovpk/tpk from the supplied
 * ovsk/tsk scalars, recomputes the account address and asserts it matches. This suite proves the
 * true key passes, that a wrong ovsk, wrong tsk, or unrelated secret is rejected with the
 * address-mismatch reason, that the fee call cannot be pointed at the account itself, and that a
 * fee call which spends as the account leaves the tx without a fee payer, which the kernel refuses.
 *
 * Run:
 *   pnpm test:sandbox test/alpha_account/entrypoint-cancel.sandbox.test.ts
 */
import { beforeAll, it, describe, expect } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { deriveMasterOutgoingViewingSecretKey } from "@aztec/stdlib/keys"
import { sha512ToGrumpkinScalar } from "@aztec/foundation/crypto/sha512"
import { DomainSeparator } from "@aztec/constants"
import { GrumpkinScalar } from "@aztec/foundation/curves/grumpkin"
import { FunctionCall, FunctionSelector, FunctionType } from "@aztec/stdlib/abi"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { PXE } from "@aztec/pxe/server"
import type { ChainInfo } from "@aztec/entrypoints/interfaces"
import type { FeeOptions } from "@aztec/wallet-sdk/base-wallet"
import { emptyTransferMeta } from "@obsidion/core/constants"
import type { TestTokenContract } from "@obsidion/contracts"

import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import { TIMEOUT, deployTestToken } from "../utils/index.js"
import { setupTest } from "../utils/helper.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import {
  buildCancelTxRequest,
  type MasterKeyScalars,
} from "../../src/obsidion/cancel/buildCancelTxRequest.js"
import { getSandboxGasSettings, proveAndSendTxRequest } from "./helpers.js"

let obsidionWallet: ObsidionWalletTest
let node: AztecNode
let pxe: PXE
let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
let deployer: AztecAddress

beforeAll(async () => {
  const setup = await setupTest()
  obsidionWallet = setup.wallet
  node = setup.node
  pxe = setup.pxe
  sponsoredFeePaymentMethod = setup.sponsoredFeePaymentMethod
  deployer = setup.accounts[0]!.getAddress()
}, TIMEOUT)

let alphaAccount: ObsidionAccount
let secretKey: Fr
let chainInfo: ChainInfo
let feeSetupCall: FunctionCall

function scalarsFromSecret(secret: Fr): MasterKeyScalars {
  const ovsk = deriveMasterOutgoingViewingSecretKey(secret)
  const tsk = sha512ToGrumpkinScalar([secret, DomainSeparator.TSK_M])
  return { ovsk: { hi: ovsk.hi, lo: ovsk.lo }, tsk: { hi: tsk.hi, lo: tsk.lo } }
}

function randomScalar(): { hi: Fr; lo: Fr } {
  const s = GrumpkinScalar.random()
  return { hi: s.hi, lo: s.lo }
}

async function buildCancel(masterKey: MasterKeyScalars, feeCall: FunctionCall = feeSetupCall) {
  const fee: FeeOptions = { gasSettings: await getSandboxGasSettings(node) }
  return buildCancelTxRequest({
    from: alphaAccount.getAddress(),
    txNonce: Fr.random(),
    fee,
    feeSetupCall: feeCall,
    masterKey,
    chainInfo,
  })
}

describe("Alpha Account: entrypoint_cancel master-key check", () => {
  it(
    "setup: create alpha account and send its first tx",
    async () => {
      const signingKey = new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer()
      const authProvider = new EcdsaK256AlphaAuthProvider(signingKey)
      secretKey = Fr.random()

      alphaAccount = await obsidionWallet.createObsidionAccount(secretKey, authProvider)

      const feeJuiceContract = FeeJuiceContract.at(
        (await node.getProtocolContractAddresses()).feeJuice,
        obsidionWallet,
      )

      // Cheap protocol call to drive the account through its first tx. Explicit gasSettings: the
      // sim-derived estimate under-counts for a first tx.
      await feeJuiceContract.methods.check_balance(0n).send({
        from: alphaAccount.getAddress(),
        fee: {
          paymentMethod: sponsoredFeePaymentMethod,
          gasSettings: await getSandboxGasSettings(node),
        },
      })

      const nodeInfo = await node.getNodeInfo()
      chainInfo = { chainId: new Fr(nodeInfo.l1ChainId), version: new Fr(nodeInfo.rollupVersion) }
      const [call] = (await sponsoredFeePaymentMethod.getExecutionPayload()).calls
      if (!call) throw new Error("sponsored fee payment method produced no fee call")
      feeSetupCall = call
    },
    TIMEOUT,
  )

  it(
    "rejects a wrong ovsk",
    async () => {
      const txRequest = await buildCancel({ ...scalarsFromSecret(secretKey), ovsk: randomScalar() })
      await expect(proveAndSendTxRequest(pxe, node, txRequest)).rejects.toThrow(/address mismatch/)
    },
    TIMEOUT,
  )

  it(
    "rejects a wrong tsk",
    async () => {
      const txRequest = await buildCancel({ ...scalarsFromSecret(secretKey), tsk: randomScalar() })
      await expect(proveAndSendTxRequest(pxe, node, txRequest)).rejects.toThrow(/address mismatch/)
    },
    TIMEOUT,
  )

  it(
    "rejects scalars derived from an unrelated secret",
    async () => {
      const txRequest = await buildCancel(scalarsFromSecret(Fr.random()))
      await expect(proveAndSendTxRequest(pxe, node, txRequest)).rejects.toThrow(/address mismatch/)
    },
    TIMEOUT,
  )

  it(
    "rejects a fee call that targets the account itself",
    async () => {
      // A self-call would run as the account and pass any sender check its own functions make.
      const selfCall = FunctionCall.from({
        name: "authorize_intents",
        to: alphaAccount.getAddress(),
        selector: await FunctionSelector.fromSignature("authorize_intents([Field;4])"),
        type: FunctionType.PRIVATE,
        hideMsgSender: false,
        isStatic: false,
        args: Array.from({ length: 4 }, () => Fr.ZERO),
        returnTypes: [],
      })
      const txRequest = await buildCancel(scalarsFromSecret(secretKey), selfCall)
      await expect(proveAndSendTxRequest(pxe, node, txRequest)).rejects.toThrow(
        /cannot target the account/,
      )
    },
    TIMEOUT,
  )

  it(
    "rejects a fee call that spends as the account: the tx has no fee payer",
    async () => {
      const owner = alphaAccount.getAddress()
      const token = (
        await deployTestToken(obsidionWallet, deployer, deployer, owner, BigInt(10e18))
      ).contract as TestTokenContract
      const balance = async () =>
        (await token.methods.balance_of(owner).simulate({ from: owner })).result
      const before = await balance()

      const transfer = await token.methods
        .transfer(owner, await AztecAddress.random(), 1e18, emptyTransferMeta(), 0)
        .getFunctionCall()
      const txRequest = await buildCancel(scalarsFromSecret(secretKey), transfer)
      await expect(proveAndSendTxRequest(pxe, node, txRequest)).rejects.toThrow(
        /Fee payer can't be empty/,
      )
      expect(await balance()).toBe(before)
    },
    TIMEOUT * 2,
  )

  it(
    "accepts the true master key",
    async () => {
      const txRequest = await buildCancel(scalarsFromSecret(secretKey))
      const receipt = await proveAndSendTxRequest(pxe, node, txRequest)
      expect(receipt.isMined()).toBe(true)
    },
    TIMEOUT,
  )
})
