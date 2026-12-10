/** What the bridge-in sheet shows of its quote, from its flow's state. */
import type { BridgeInQuote } from "@obsidion/front-core/headless"
import copy from "../../deposit/sendFromWallet.copy"
import { fmt } from "../../fmt"
import {
  addDollars,
  bridgeCharged,
  bridgeDollarFee,
  bridgeFeeUsd,
  type BridgePrompt,
} from "./bridgeChains"
import type { BridgeInPromptStep, BridgeInState } from "./bridgeInTransition"

/** The origin chain's name and the coin sent, as the sheet names them. */
export interface BridgePromptNames {
  network: string
  coin: string
}

/** What the review says the wallet will ask for, from the prompts a send makes. */
export function bridgePromptsLine(prompts: BridgePrompt[], names: BridgePromptNames): string {
  const allows = prompts.includes("allow")
  const times =
    prompts.length === 2 ? copy.prompts.twice : fmt(copy.prompts.times, { count: prompts.length })
  if (prompts[0] === "switch")
    return allows
      ? fmt(copy.prompts.switchAllow, { times, network: names.network, coin: names.coin })
      : fmt(copy.prompts.switch, { network: names.network })
  return allows ? fmt(copy.prompts.allow, { times, coin: names.coin }) : copy.prompts.send
}

/** The callout for the wallet prompt open now, with where it falls among the send's prompts. */
export function bridgePromptLine(
  { step, at, of }: BridgeInPromptStep,
  names: BridgePromptNames,
): string {
  if (step === "switch") return fmt(copy.prompt.switch, { network: names.network, at, of })
  if (step === "allow") return fmt(copy.prompt.allow, { coin: names.coin, at, of })
  return of > 1 ? fmt(copy.prompt.send, { at, of }) : copy.prompt.sendOnly
}

/** The answer shown for `key`, if the sheet holds one for it. */
export const selectQuote = (s: BridgeInState, key: string | undefined) =>
  key !== undefined && s.quote?.key === key ? s.quote : undefined

/**
 * A quote's fees in dollars, decimal. A dollar coin's bridge fee is its whole loss to what lands,
 * else the provider's price; the whole fee adds the deposit fee, once known.
 */
export function bridgeInFees(
  quote: BridgeInQuote,
  {
    fixed,
    dollars,
    inDecimals,
    outDecimals,
    depositFee,
  }: {
    fixed: boolean
    /** The origin coin is a dollar coin. */
    dollars: boolean
    inDecimals: number
    outDecimals: number
    depositFee?: string
  },
): { bridge?: string; whole?: string } {
  const bridge = dollars
    ? bridgeDollarFee(quote, bridgeCharged(quote, fixed), inDecimals, outDecimals)
    : bridgeFeeUsd(quote, outDecimals)
  const whole =
    bridge !== undefined && depositFee !== undefined ? addDollars(bridge, depositFee) : undefined
  return { bridge, whole }
}
