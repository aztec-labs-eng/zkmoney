import type { L2Tips } from "@aztec/stdlib/block"

export interface TipHeights {
  proposed?: number
  checkpointed?: number
  proven?: number
  finalized?: number
}

/**
 * L2Tips from plain heights. Omitting a tier leaves that tip absent, which the real node only
 * does on a young chain — the one cast here covers both that and the BlockNumber branding.
 */
export function makeTips(heights: TipHeights, hashAt: (n: number) => string = (n) => `a-${n}`) {
  const block = (n: number) => ({ number: n, hash: hashAt(n) })
  const tip = (n: number) => ({ block: block(n), checkpoint: { number: n, hash: `cp-${n}` } })
  return {
    proposed: heights.proposed === undefined ? undefined : block(heights.proposed),
    checkpointed: heights.checkpointed === undefined ? undefined : tip(heights.checkpointed),
    proven: heights.proven === undefined ? undefined : tip(heights.proven),
    finalized: heights.finalized === undefined ? undefined : tip(heights.finalized),
  } as unknown as L2Tips
}
