import { bestEffort } from "@obsidion/core/errors"
import { isRetiredRollupSource } from "@obsidion/core/oxide"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { within } from "@obsidion/front-core/headless"

/** How long one read of a retired rollup's deployment may hold a sign-in that found no account. */
export const RETIRED_READ_MS = 10_000

/** A manifest of the config profile's earlier generations and the portals the profile pins in it. */
export interface SourceRollup {
  manifestUrl: string
  pins: readonly { portal: string; expectedGitSha?: string }[]
}

/** The pinned deployment of one portal in one manifest. */
export type SourcePin = SourceRollup["pins"][number] & { manifestUrl: string }

/**
 * The rollups this deployment cut over from: those its own manifest lists, and those the earlier
 * generations pin that share its L1 chain and name registry. On mainnet only the earlier
 * generations' manifests list v5. A read that fails or stalls leaves its rollups out and keeps the
 * others.
 */
export async function retiredRollupsOf(
  pinned: OxideEnvTuple,
  sources: readonly SourceRollup[],
  reads: {
    /** The retired rollups the pinned manifest lists. */
    listed(): Promise<readonly OxideEnvTuple[]>
    load(pin: SourcePin): Promise<OxideEnvTuple>
  },
): Promise<OxideEnvTuple[]> {
  const bounded = <T>(work: Promise<T>, label: string) =>
    bestEffort("config.unread", within(work, label, { ms: RETIRED_READ_MS }))
  const [listed, earlier] = await Promise.all([
    bounded(reads.listed(), "retired rollups"),
    Promise.all(
      sources.flatMap(({ manifestUrl, pins }) =>
        pins.map((pin) => bounded(reads.load({ ...pin, manifestUrl }), "earlier manifest")),
      ),
    ),
  ])
  return [
    ...(listed ?? []),
    ...earlier.flatMap((source) =>
      source && isRetiredRollupSource(source, pinned) ? [source] : [],
    ),
  ]
}
