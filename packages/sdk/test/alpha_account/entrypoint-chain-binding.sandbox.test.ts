/**
 * The entrypoint witness is bound to the account, chain id and rollup version, checked against the
 * real K256 test class through `pxe.proveTx`.
 *
 * The control signs the wrapped message and mines. The regression guard signs the bare payload hash
 * and attaches that witness under both the bare key and the wrapped key: a contract that did not
 * bind the challenge would read it under the bare key and accept, this one reads it under the
 * wrapped key and refuses inside `validate`. Two more cases sign the wrapped message for another
 * chain id or another version and offer it under this chain's key, the shape of a replay; the
 * signature check alone refuses those. A last case does the same to `authorize_intents`, the
 * sponsored path's own signature.
 *
 * Run:
 *   pnpm test:sandbox test/alpha_account/entrypoint-chain-binding.sandbox.test.ts
 */
import { beforeAll, describe, expect, it } from "vitest"
import { Fr } from "@aztec/aztec.js/fields"
import { AuthWitness, computeOuterAuthWitHash } from "@aztec/stdlib/auth-witness"
import { mergeExecutionPayloads, TxExecutionRequest } from "@aztec/stdlib/tx"
import { EncodedAppEntrypointCalls } from "@aztec/entrypoints/encoding"
import { AccountFeePaymentMethodOptions } from "@aztec/entrypoints/account"
import type { ChainInfo } from "@aztec/entrypoints/interfaces"
import { SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { Contract } from "@aztec/aztec.js/contracts"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import type { AztecNode } from "@aztec/aztec.js/node"
import type { PXE } from "@aztec/pxe/server"
import { DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"

import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import {
  computeIntentsOnlyAuthWitHash,
  computeIntentsOnlySignatureHash,
  padIntentHashes,
} from "../../src/feePaymentMethod/sponsoredCall.js"
import { EcdsaK256AlphaAuthProvider } from "../../src/obsidion/alpha/auth/EcdsaK256AlphaAuthProvider.js"
import { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import { TIMEOUT } from "../utils/index.js"
import { setupTest } from "../utils/helper.js"
import { getSandboxGasSettings, proveAndSendTxRequest } from "./helpers.js"

let wallet: ObsidionWalletTest
let node: AztecNode
let pxe: PXE
let sponsoredFeePaymentMethod: SponsoredFeePaymentMethod
let account: ObsidionAccount
let provider: EcdsaK256AlphaAuthProvider
let chainInfo: ChainInfo

beforeAll(async () => {
  const setup = await setupTest()
  wallet = setup.wallet
  node = setup.node
  pxe = setup.pxe
  sponsoredFeePaymentMethod = setup.sponsoredFeePaymentMethod

  provider = new EcdsaK256AlphaAuthProvider(new Fr(Fr.random().toBigInt() % Fr.MODULUS).toBuffer())
  account = await wallet.createObsidionAccount(Fr.random(), provider)
  chainInfo = await wallet.getChainInfo()
}, TIMEOUT)

/** A cheap sponsored protocol call through `entrypoint`, with the hashes the entrypoint signs over. */
async function buildRequest() {
  const feeJuice = FeeJuiceContract.at((await node.getProtocolContractAddresses()).feeJuice, wallet)
  const exec = mergeExecutionPayloads([
    await sponsoredFeePaymentMethod.getExecutionPayload(),
    await feeJuice.methods.check_balance(0n).request(),
  ])
  const txNonce = Fr.random()
  const request = await account.createTxExecutionRequest(
    exec,
    await getSandboxGasSettings(node),
    chainInfo,
    {
      cancellable: false,
      txNonce,
      feePaymentMethodOptions: AccountFeePaymentMethodOptions.EXTERNAL,
    },
  )
  const inner = await (await EncodedAppEntrypointCalls.create(exec.calls, txNonce)).hash()
  const outer = await computeOuterAuthWitHash(
    account.getAddress(),
    chainInfo.chainId,
    chainInfo.version,
    inner,
  )
  return { request, inner, outer }
}

/** The same request with the entrypoint witness (the last one) replaced. */
function withEntrypointWitnesses(request: TxExecutionRequest, witnesses: AuthWitness[]) {
  return TxExecutionRequest.from({
    ...request,
    authWitnesses: [...request.authWitnesses.slice(0, -1), ...witnesses],
  })
}

describe("Alpha Account: the entrypoint witness is bound to the account, chain and version", () => {
  it(
    "accepts the witness signed over the bound message",
    async () => {
      const { request } = await buildRequest()
      await proveAndSendTxRequest(pxe, node, request)
    },
    TIMEOUT,
  )

  it(
    "refuses a witness signed over the bare payload hash, offered under both keys",
    async () => {
      const { request, inner, outer } = await buildRequest()
      const bare = await provider.createAuthWit(inner)
      const tampered = withEntrypointWitnesses(request, [
        new AuthWitness(inner, bare.witness),
        new AuthWitness(outer, bare.witness),
      ])
      await expect(proveAndSendTxRequest(pxe, node, tampered)).rejects.toThrow(
        /entrypoint validation failed/,
      )
    },
    TIMEOUT,
  )

  it(
    "refuses a witness signed for another chain id",
    async () => {
      const { request, inner, outer } = await buildRequest()
      const otherChain = await computeOuterAuthWitHash(
        account.getAddress(),
        chainInfo.chainId.add(new Fr(1)),
        chainInfo.version,
        inner,
      )
      const signed = await provider.createAuthWit(otherChain)
      const tampered = withEntrypointWitnesses(request, [new AuthWitness(outer, signed.witness)])
      await expect(proveAndSendTxRequest(pxe, node, tampered)).rejects.toThrow(
        /entrypoint validation failed/,
      )
    },
    TIMEOUT,
  )

  it(
    "refuses a witness signed for another rollup version",
    async () => {
      const { request, inner, outer } = await buildRequest()
      const otherVersion = await computeOuterAuthWitHash(
        account.getAddress(),
        chainInfo.chainId,
        chainInfo.version.add(new Fr(1)),
        inner,
      )
      const signed = await provider.createAuthWit(otherVersion)
      const tampered = withEntrypointWitnesses(request, [new AuthWitness(outer, signed.witness)])
      await expect(proveAndSendTxRequest(pxe, node, tampered)).rejects.toThrow(
        /entrypoint validation failed/,
      )
    },
    TIMEOUT,
  )

  it(
    "refuses an authorize_intents witness signed over the bare intents-only hash",
    async () => {
      const intents = padIntentHashes([Fr.random()])
      const inner = await computeIntentsOnlySignatureHash(intents)
      const outer = await computeIntentsOnlyAuthWitHash(account.getAddress(), chainInfo, intents)
      const bare = await provider.createAuthWit(inner)
      const artifact = await getHardcodedArtifact(DEFAULT_CONTRACTS.obsidionAccountAlphaTest)
      // The outer tx rides `entrypoint_with_intent`, signed correctly; only the inner call's
      // witness is the bare one, offered under both keys.
      await expect(
        Contract.at(account.getAddress(), artifact, wallet).methods.authorize_intents!(intents)
          .with({
            authWitnesses: [
              new AuthWitness(inner, bare.witness),
              new AuthWitness(outer, bare.witness),
            ],
          })
          .send({ from: account.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } }),
      ).rejects.toThrow(/authorize_intents validation failed/)
    },
    TIMEOUT,
  )
})
