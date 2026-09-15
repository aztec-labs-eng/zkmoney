/**
 * The swap leg of an invoice payment: the escrow's withdrawal burns to a counterfactual
 * `SwapEscrow` that turns the portal's DAI into the USDC Bridge asked for, at Bridge's deposit
 * address. What the payer chooses (recovery address, nonce) goes to the escrow as claim arguments,
 * the L1-operation broadcast rides the same batch so relayers deploy and run the swap, and the
 * withdraw meta records it all for a device rebuilding the payment from chain.
 */
import type { ContractFunctionInteraction } from "@aztec/aztec.js/contracts"
import type { Fr } from "@aztec/aztec.js/fields"
import type { Address, Hex } from "viem"
import { WITHDRAW_PROCESSOR_TIP } from "@obsidion/core/constants"
import type { ObsidionWallet } from "../../obsidion/ObsidionWallet.js"
import { buildSwapBroadcast, planSwapOnWithdraw, type SwapOnWithdrawPlan } from "../../oxide/swapOnWithdraw.js"
import { buildWithdrawMeta } from "../withdrawMeta.js"
import type { InvoiceDeductions, InvoiceTerms } from "./invoiceDeposit.js"
import type { InvoiceSwapArgs } from "./invoiceEscrow.js"

export interface InvoiceSwapLeg {
  swap: InvoiceSwapArgs
  swapBroadcast: ContractFunctionInteraction
  plan: SwapOnWithdrawPlan
}

/** The addresses the leg is planned against, all from the deployment's oxide tuple. */
export interface InvoiceSwapAddresses {
  swapEscrowFactory: Address
  dai: Address
  broadcaster: string
}

export async function invoiceSwapLeg(args: {
  wallet: ObsidionWallet
  terms: InvoiceTerms
  /** Bridge's deposit address: the swap's recipient, as the payout proof publishes it. */
  depositAddress: Address
  recovery: Address
  nonce: Fr
  deductions: InvoiceDeductions
  addresses: InvoiceSwapAddresses
}): Promise<InvoiceSwapLeg> {
  const { wallet, terms, depositAddress, recovery, nonce, deductions, addresses } = args
  if (BigInt(addresses.swapEscrowFactory) !== terms.swapFactory) {
    throw new Error("the terms name another swap factory than this deployment's")
  }
  const nonceHex = nonce.toString() as Hex
  const plan = planSwapOnWithdraw({
    swapEscrowFactory: addresses.swapEscrowFactory,
    output: "USDC",
    l1Recipient: depositAddress,
    recoveryAddress: recovery,
    amount: terms.funded,
    processorTip: WITHDRAW_PROCESSOR_TIP,
    proverTip: 0n,
    fpcFundingCut: deductions.cut,
    relayerTip: terms.relayerTip,
    nonce: nonceHex,
  })
  const swapBroadcast = await buildSwapBroadcast(wallet, plan, addresses)
  const meta = buildWithdrawMeta({
    swap: {
      output: "USDC",
      recipient: depositAddress,
      factory: addresses.swapEscrowFactory,
      recoveryAddress: recovery,
      relayerTip: terms.relayerTip,
      nonce: nonceHex,
    },
  })
  return { swap: { recovery: BigInt(recovery), nonce, meta }, swapBroadcast, plan }
}
