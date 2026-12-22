import { isAddressEqual, type Address } from "viem"
import type {
  ScannedWithdrawEvent,
  WithdrawEventSource,
} from "../../services/withdrawal/withdrawEventSource.js"
import type { SkyWithdrawalMemo } from "../../services/withdrawal/withdrawalMemo.js"

export type SkyEscrowBurn = ScannedWithdrawEvent & { sky: SkyWithdrawalMemo }

export function readSkyEscrowBurn(
  burn: ScannedWithdrawEvent,
  factory: Address,
): SkyEscrowBurn | undefined {
  const { sky } = burn
  return sky && isAddressEqual(sky.factory, factory) ? { ...burn, sky } : undefined
}

export async function recoverSkyEscrowBurns(
  source: Pick<WithdrawEventSource, "scanWithdrawals">,
  args: { factories: readonly Address[]; fromBlock: number; toBlockExclusive: number },
): Promise<{ burns: SkyEscrowBurn[]; unread: boolean }> {
  const { withdrawals, unread } = await source.scanWithdrawals(
    args.fromBlock,
    args.toBlockExclusive,
  )
  const burns = withdrawals.flatMap((burn) => {
    const factory = args.factories.find((f) => burn.sky && isAddressEqual(burn.sky.factory, f))
    return (factory && readSkyEscrowBurn(burn, factory)) ?? []
  })
  return { burns, unread: unread.length > 0 }
}
