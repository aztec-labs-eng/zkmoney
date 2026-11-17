export type ScanDestination = { to: string; state?: { searchTag: string } }
export type ScanResult =
  | { kind: "destination"; destination: ScanDestination }
  | { kind: "error"; message: string }
