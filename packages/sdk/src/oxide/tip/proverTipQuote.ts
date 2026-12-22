import { ProverSubsidyAbi } from "@oxide/l1-contracts/artifacts.js"
import { quoteProverTip } from "@obsidion/app-client/partial_epoch_proof_profit.js"
import type { Address, PublicClient } from "viem"
import { PROVER_TIP_GAS_PRICE_BUFFER_BPS } from "@obsidion/core/constants"
import { readTipPrices, type TipTokenPrice } from "./tipQuote.js"

const tipStep = (decimals: number) => (decimals > 2 ? 10n ** BigInt(decimals - 2) : 1n)

export const PROVER_TIP_STEP = tipStep(18)

export interface ProverTipQuote {
  proverTip: bigint
  gasPriceWei: bigint
  usdPerEth: bigint
  subsidy: bigint
}

export async function quoteWithdrawalProverTip(
  client: PublicClient,
  args: {
    chainId: bigint
    proverSubsidy?: Address
    checkpointCount?: bigint
    token?: TipTokenPrice
  },
): Promise<ProverTipQuote> {
  const [gasPriceWei, prices, subsidy] = await Promise.all([
    client.getGasPrice(),
    readTipPrices(client, { eth: { chainId: args.chainId }, token: args.token }),
    args.proverSubsidy
      ? client.readContract({
          address: args.proverSubsidy,
          abi: ProverSubsidyAbi,
          functionName: "quoteSubsidy",
          args: [1n],
        })
      : Promise.resolve(0n),
  ])
  const tip = quoteProverTip({
    gasPriceWei: (gasPriceWei * PROVER_TIP_GAS_PRICE_BUFFER_BPS) / 10_000n,
    usdPerEth: prices.usdPerEth,
    tokenPrice: prices.token,
    subsidyForOneClaim: subsidy,
    checkpointCount: args.checkpointCount ?? 1n,
  })
  const step = tipStep(prices.token.decimals)
  return {
    proverTip: ((tip + step - 1n) / step) * step,
    gasPriceWei,
    usdPerEth: prices.usdPerEth,
    subsidy,
  }
}
