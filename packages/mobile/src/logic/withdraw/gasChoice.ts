import type { WithdrawQuote } from "@obsidion/mobile-engine/protocol"
import { defaultGas, GAS_CHIPS, GAS_UNIT } from "@obsidion/wallet-features/withdraw/gasShare"
import { gasFits, type Balance } from "../pay/pay.ts"

/** What the pay sheet asks after the amount: the shares of ETH for gas on offer, and the one picked. */
export interface GasChoice {
  /** In DAI base units, None (`0n`) first. None alone when no other fits. */
  choices: readonly bigint[]
  gas: bigint
}

/**
 * The ETH for gas a withdrawal asks about, from what its quote says of the address: nothing for one
 * that holds ETH or can't take it. It offers the shares that fit beside `amount` in the balance and
 * the limit. A share picked before stays while it fits, else it starts where the web's gas step does.
 */
export function gasChoice(
  offer: Extract<WithdrawQuote, { valid: true }>["gas"],
  amount: string,
  balance: Balance | undefined,
  picked?: bigint,
): GasChoice | undefined {
  if (!offer || offer.hasEth) return undefined
  const fits = (gas: bigint) => !balance || gasFits(amount, gas, balance, offer.limit)
  const choices = GAS_CHIPS.filter((gas) => gas === 0n || fits(gas))
  return {
    choices,
    gas: picked !== undefined && choices.includes(picked) ? picked : defaultGas(false, fits),
  }
}

/** A share of ETH for gas as the choices and the line under Send show it: `$5`. */
export const shownGas = (gas: bigint) => `$${gas / GAS_UNIT}`
