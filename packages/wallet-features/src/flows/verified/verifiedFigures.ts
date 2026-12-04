import { DEFAULT_DECIMALS } from "@obsidion/core/constants"
import { rescale, type VerifiedLine } from "@obsidion/front-core/headless"

/** What the accounts hold together, at Main's decimals; undefined until each figure is read. */
export function selectTotal(figures: readonly (bigint | undefined)[]): bigint | undefined {
  return figures.every((figure) => figure !== undefined)
    ? figures.reduce((sum, figure) => sum + figure, 0n)
    : undefined
}

/** The Verified line's balance at Main's decimals. */
export const verifiedAtMainDecimals = ({ atomic, decimals }: VerifiedLine): bigint | undefined =>
  atomic === undefined ? undefined : rescale(atomic, decimals, DEFAULT_DECIMALS)
