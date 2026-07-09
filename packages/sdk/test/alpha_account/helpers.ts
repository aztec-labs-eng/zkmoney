import type { BatchCall } from "@aztec/aztec.js/contracts"
import type { FeePaymentMethod, SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { AztecAddress } from "@aztec/stdlib/aztec-address"
import type { TeeSigner } from "@oxide/oxide-lib/types.js"

import type { AssertedTokenContract } from "../../src/index.js"
import { buildTeeOperation } from "../../src/index.js"
import type { ObsidionAccount } from "../../src/obsidion/alpha/account/ObsidionAccount.js"
import type { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import type { Operation, SpendMetadataResolver } from "../../src/oxide/index.js"
import { profileExecutionPayload } from "../utils/profiler.js"

export type AssertedTokenTeeTestContext = {
  wallet: ObsidionWalletTest
  tokenContract: AssertedTokenContract
  teeSigner: TeeSigner
  paymentMethod: SponsoredFeePaymentMethod
}

export type TeeCallResult = {
  batchCall: BatchCall
  sendOptions: {
    from: AztecAddress
    fee: { paymentMethod: FeePaymentMethod } | undefined
    additionalScopes: AztecAddress[] | undefined
    finalize: Awaited<ReturnType<typeof buildTeeOperation>>["sendOpts"]["finalize"]
  }
}

/** AssertedToken needs TEE capsules; bare `.send()` fails in brillig note preprocessing. */
export async function buildAssertedTokenTeeCall(
  ctx: AssertedTokenTeeTestContext,
  from: AztecAddress,
  op: Operation,
  resolveSpendMetadata: SpendMetadataResolver,
): Promise<TeeCallResult> {
  const { batchCall, sendOpts } = await buildTeeOperation(
    { wallet: ctx.wallet, node: ctx.wallet.node, paymentMethod: ctx.paymentMethod },
    from,
    {
      tokenContract: ctx.tokenContract,
      signer: ctx.teeSigner,
      operations: [op],
      buildOperationCall: (o, capsules) => {
        switch (o.kind) {
          case "transfer":
            return ctx.tokenContract.methods
              .transfer_private_to_private!(o.from, o.to, o.amount, 0)
              .with({ capsules })
          case "outerCall":
            return o.interaction.with({ capsules, authWitnesses: o.authwits ?? [] })
          default:
            throw new Error(`unsupported op kind in alpha account tests: ${o.kind}`)
        }
      },
      resolveSpendMetadata,
    },
  )
  return {
    batchCall,
    sendOptions: {
      from,
      fee: sendOpts.fee,
      additionalScopes: sendOpts.additionalScopes,
      finalize: sendOpts.finalize,
    },
  }
}

export async function buildAlphaTeeCall(
  ctx: AssertedTokenTeeTestContext,
  account: ObsidionAccount,
  op: Operation,
): Promise<TeeCallResult> {
  return buildAssertedTokenTeeCall(
    ctx,
    account.getAddress(),
    op,
    await account.makeSpendMetadataResolver(),
  )
}

export async function sendAssertedTokenTransferViaTee(
  ctx: AssertedTokenTeeTestContext,
  from: AztecAddress,
  to: AztecAddress,
  amount: bigint,
  resolveSpendMetadata: SpendMetadataResolver,
) {
  const { batchCall, sendOptions } = await buildAssertedTokenTeeCall(
    ctx,
    from,
    { kind: "transfer", from, to, amount },
    resolveSpendMetadata,
  )
  return batchCall.send(sendOptions as any)
}

export async function sendAlphaTransferViaTee(
  ctx: AssertedTokenTeeTestContext,
  account: ObsidionAccount,
  to: AztecAddress,
  amount: bigint,
) {
  const { batchCall, sendOptions } = await buildAlphaTeeCall(ctx, account, {
    kind: "transfer",
    from: account.getAddress(),
    to,
    amount,
  })
  return batchCall.send(sendOptions as any)
}

export async function profileTeeBatch(
  ctx: AssertedTokenTeeTestContext,
  batchCall: BatchCall,
  from: AztecAddress,
  label: string,
) {
  await profileExecutionPayload(ctx.wallet, await batchCall.request(), { from, label })
}

/** Alpha-account tests: spend metadata comes from the account's own keys. */
export function createAlphaTeeHelpers(ctx: AssertedTokenTeeTestContext) {
  return {
    buildTeeCall: (account: ObsidionAccount, op: Operation) => buildAlphaTeeCall(ctx, account, op),
    sendTransferViaTee: (account: ObsidionAccount, to: AztecAddress, amount: bigint) =>
      sendAlphaTransferViaTee(ctx, account, to, amount),
    profileTeeBatch: (batchCall: BatchCall, from: AztecAddress, label: string) =>
      profileTeeBatch(ctx, batchCall, from, label),
  }
}

/** Schnorr-fixture callers (e.g. recovery priming): use the sandbox spend-metadata resolver. */
export function createAssertedTokenTeeHelpers(
  ctx: AssertedTokenTeeTestContext,
  resolveSpendMetadata: SpendMetadataResolver,
) {
  return {
    buildTeeCall: (from: AztecAddress, op: Operation) =>
      buildAssertedTokenTeeCall(ctx, from, op, resolveSpendMetadata),
    sendTransferViaTee: (from: AztecAddress, to: AztecAddress, amount: bigint) =>
      sendAssertedTokenTransferViaTee(ctx, from, to, amount, resolveSpendMetadata),
  }
}
