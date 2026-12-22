import type { DepositTokenOption } from "@obsidion/front-core/headless"

export function spottedFunds(
  coins: readonly DepositTokenOption[],
  picked: DepositTokenOption,
  funded: bigint,
  fundingTokenSymbol: string | undefined,
): { coin: DepositTokenOption; funded: bigint } {
  const coin = coins.find((c) => c.symbol === fundingTokenSymbol) ?? picked
  return { coin, funded: (funded * 10n ** BigInt(coin.decimals)) / 10n ** BigInt(picked.decimals) }
}
