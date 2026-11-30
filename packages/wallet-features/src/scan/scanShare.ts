/** One scanner opening: the route and identity it opened under. */
export interface ScanShareOpening {
  routeKey: string
  identityKey?: string
}

/** Whether `opening` still shows: the same route and identity, with Scan still available. */
export function scanShareShows(
  opening: ScanShareOpening,
  current: { routeKey: string; identityKey?: string; scanAvailable: boolean },
): boolean {
  return (
    opening.routeKey === current.routeKey &&
    opening.identityKey === current.identityKey &&
    current.scanAvailable
  )
}
