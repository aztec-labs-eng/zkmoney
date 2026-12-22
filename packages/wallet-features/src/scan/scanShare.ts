export interface ScanShareOpening {
  routeKey: string
  identityKey?: string
}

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
