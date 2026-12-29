/**
 * The ETH for network fees a withdrawal to an Ethereum address can carry, as both fronts offer it.
 * It imports no other package, since the app's Metro bundles it without watching them.
 */

/** One DAI, 18 decimals, built from text: a build that lowers `**` to `Math.pow` breaks on a BigInt. */
export const GAS_UNIT = BigInt(`1${"0".repeat(18)}`)

/** Dollars of DAI that land as ETH, on top of the funds; within the executor's gas share cap. */
export const GAS_CHIPS: readonly bigint[] = [0n, 1n, 5n, 10n, 15n].map((d) => d * GAS_UNIT)
/** Where an address without ETH starts, when the balance covers it; then $1, then None. */
const DEFAULT_GAS = [GAS_CHIPS[2]!, GAS_CHIPS[1]!]

/** The gas share a withdrawal starts at: none for an address with ETH, else the first that `fits`. */
export const defaultGas = (hasEth: boolean, fits: (gas: bigint) => boolean): bigint =>
  hasEth ? 0n : DEFAULT_GAS.find(fits) ?? 0n
