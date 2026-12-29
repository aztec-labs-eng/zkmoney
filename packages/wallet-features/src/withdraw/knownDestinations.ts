/**
 * Destinations the withdraw address step recognizes from a pasted address. Each has its own check;
 * the step names the first one whose check knows the address, in place of the privacy rating.
 */
export const KNOWN_DESTINATIONS = ["etherfi"] as const

export type KnownDestination = (typeof KNOWN_DESTINATIONS)[number]

/** The known destination whose check recognized the address, if any. */
export const knownDestination = (
  recognized: Readonly<Record<KnownDestination, boolean>>,
): KnownDestination | undefined => KNOWN_DESTINATIONS.find((id) => recognized[id])
