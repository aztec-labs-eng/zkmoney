export const KNOWN_DESTINATIONS = ["etherfi"] as const

export type KnownDestination = (typeof KNOWN_DESTINATIONS)[number]

export const knownDestination = (
  recognized: Readonly<Record<KnownDestination, boolean>>,
): KnownDestination | undefined => KNOWN_DESTINATIONS.find((id) => recognized[id])
