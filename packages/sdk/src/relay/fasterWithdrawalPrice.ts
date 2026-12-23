/**
 * What a faster withdrawal costs its user, in the burned token: what a prover needs to post a partial-epoch proof
 * covering one withdrawal early, by oxide's `quoteProverTip`, at a buffered L1 gas price since the prover decides
 * minutes after the burn. The burn pays it to the fee jar in its fee cut, and the release's latency tip, in AZTEC,
 * pays the prover.
 */
import { quoteProverTip } from "@obsidion/app-client/partial_epoch_proof_profit.js"
import type { PublicClient } from "viem"
import { PROVER_TIP_GAS_PRICE_BUFFER_BPS } from "@obsidion/core/constants"
import { readTipPrices, type TipTokenPrice } from "../oxide/usdPrices.js"

/** Tips are rounded up to one hundredth of a whole token: a cent of a dollar token. */
const tipStep = (decimals: number) => (decimals > 2 ? 10n ** BigInt(decimals - 2) : 1n)

/** The rounding step of an 18-dec token. */
export const PROVER_TIP_STEP = tipStep(18)

export interface ProverTipQuote {
  /** Portal token units, a whole number of hundredths of a token. */
  proverTip: bigint
  /** The L1 gas price read now. The tip is quoted at it times `PROVER_TIP_GAS_PRICE_BUFFER_BPS`. */
  gasPriceWei: bigint
  /** ETH/USD feed answer, 8 decimals. */
  usdPerEth: bigint
}

export async function quoteWithdrawalProverTip(
  client: PublicClient,
  args: {
    chainId: bigint
    /** Checkpoints the partial proof covers: the burn's index in its epoch. */
    checkpointCount?: bigint
    /** The portal token, as the prover's price oracle values it. An 18-dec dollar token by default. */
    token?: TipTokenPrice
  },
): Promise<ProverTipQuote> {
  const [gasPriceWei, prices] = await Promise.all([
    client.getGasPrice(),
    readTipPrices(client, { eth: { chainId: args.chainId }, token: args.token }),
  ])
  const tip = quoteProverTip({
    gasPriceWei: (gasPriceWei * PROVER_TIP_GAS_PRICE_BUFFER_BPS) / 10_000n,
    usdPerEth: prices.usdPerEth,
    tokenPrice: prices.token,
    checkpointCount: args.checkpointCount ?? 1n,
  })
  const step = tipStep(prices.token.decimals)
  return {
    proverTip: ((tip + step - 1n) / step) * step,
    gasPriceWei,
    usdPerEth: prices.usdPerEth,
  }
}
