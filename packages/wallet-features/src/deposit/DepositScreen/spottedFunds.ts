import type { DepositTokenOption } from "@obsidion/front-core/headless"

/**
 * Spotted funds in the coin the rail saw reach the address, which need not be the one picked. The
 * rail reads them in the picked coin's units, and any stablecoin funds the row one to one.
 */
export function spottedFunds(
  coins: readonly DepositTokenOption[],
  picked: DepositTokenOption,
  funded: bigint,
  fundingTokenSymbol: string | undefined,
): { coin: DepositTokenOption; funded: bigint } {
  const coin = coins.find((c) => c.symbol === fundingTokenSymbol) ?? picked
  return { coin, funded: (funded * 10n ** BigInt(coin.decimals)) / 10n ** BigInt(picked.decimals) }
}
