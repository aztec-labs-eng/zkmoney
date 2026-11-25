/** The two surfaces the shell's scanner overlay shows. */
export type ScanSurface = "scan" | "share"

/** One opening: the surface it shows, the one it opened on, and the route and identity it opened under. */
export interface ScanShareOpening {
  surface: ScanSurface
  origin: ScanSurface
  routeKey: string
  identityKey?: string
}

/** Whether `opening` still shows: the same route and identity, and Scan available while either end of it is Scan. */
export function scanShareShows(
  opening: ScanShareOpening,
  current: { routeKey: string; identityKey?: string; scanAvailable: boolean },
): boolean {
  return (
    opening.routeKey === current.routeKey &&
    opening.identityKey === current.identityKey &&
    ((opening.surface !== "scan" && opening.origin !== "scan") || current.scanAvailable)
  )
}
