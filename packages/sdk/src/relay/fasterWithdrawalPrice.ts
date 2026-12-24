/**
 * What a faster withdrawal costs its user, in the burned token: what a prover needs to post a partial-epoch proof
 * covering one withdrawal early, by app-client's `quoteProverTip`, at a buffered L1 gas price since the prover
 * decides minutes after the burn. The burn pays it to the fee jar in its fee cut, and the release's latency tip, in
 * AZTEC, pays the prover.
 */
import { quoteProverTip } from "@obsidion/app-client/prover_tip.js"
import type { PublicClient } from "viem"
import { PROVER_TIP_GAS_PRICE_BUFFER_BPS } from "@obsidion/core/constants"
import { readEthUsd } from "../oxide/usdPrices.js"

/** A tip is a whole number of cents. */
const CENT = 10n ** 16n

export interface ProverTipQuote {
  /** Units of the burned token, an 18-decimal dollar token. */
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
    checkpointCount: bigint
  },
): Promise<ProverTipQuote> {
  const [gasPriceWei, usdPerEth] = await Promise.all([
    client.getGasPrice(),
    readEthUsd(client, args.chainId),
  ])
  const tip = quoteProverTip({
    gasPriceWei: (gasPriceWei * PROVER_TIP_GAS_PRICE_BUFFER_BPS) / 10_000n,
    usdPerEth,
    checkpointCount: args.checkpointCount,
  })
  return { proverTip: ((tip + CENT - 1n) / CENT) * CENT, gasPriceWei, usdPerEth }
}
