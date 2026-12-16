import {
  depositArrivalSeconds,
  depositSettlesIn,
  isSettledSipaPhase,
  type ArrivalGrid,
  type FeedItem,
  type SipaDeposit,
  type SpotAsset,
} from "@obsidion/front-core/headless"

type AssetTokens = Pick<SpotAsset, "held">

const same = (a: string | undefined, b: string) => a?.toLowerCase() === b.toLowerCase()

/** Whether a feed item moves `asset`: a deposit that settles in its token, or a withdrawal that burns it. */
export function movesAsset(item: FeedItem, asset: AssetTokens): boolean {
  if (item.kind === "deposit") return same(depositSettlesIn(item.record), asset.held.underlying)
  if (item.kind === "withdrawal") return same(item.record.deployment?.l2Token, asset.held.l2Token)
  return false
}

/**
 * The id of the investing asset a deposit that settles in `settlesIn` lands in; undefined when it
 * lands in Wallet.
 */
export const landingAsset = (
  settlesIn: string | undefined,
  assets: readonly Pick<SpotAsset, "id" | "held">[],
): string | undefined => assets.find((asset) => same(settlesIn, asset.held.underlying))?.id

/** What of an asset is on its way to the account. */
export interface AssetArriving {
  /** In the asset's base units. */
  units: bigint
  /** When the earliest of its deposits was funded, ms epoch. */
  since: number
}

/** The deposits still on their way that settle in `asset`; undefined when none is. */
export function selectArriving(
  records: readonly SipaDeposit[],
  asset: Pick<SpotAsset, "held" | "decimals">,
): AssetArriving | undefined {
  let units = 0n
  let since = Infinity
  for (const record of records) {
    if (isSettledSipaPhase(record.phase)) continue
    if (!same(depositSettlesIn(record), asset.held.underlying)) continue
    const { amountAtomic, tokenDecimals = asset.decimals, startTime } = record
    const shift = asset.decimals - tokenDecimals
    const atomic = BigInt(amountAtomic)
    units += shift >= 0 ? atomic * 10n ** BigInt(shift) : atomic / 10n ** BigInt(-shift)
    since = Math.min(since, startTime)
  }
  return since === Infinity ? undefined : { units, since }
}

/** When a deposit funded at `since` should credit the balance, ms epoch, from the slot grid. */
export const arrivalAt = (grid: ArrivalGrid, since: number): number =>
  since + depositArrivalSeconds({ nowSeconds: Math.floor(since / 1000), ...grid }) * 1000
