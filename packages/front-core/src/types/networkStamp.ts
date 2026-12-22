export type OnNetwork<T> = T & { networkId: string }

export function stampedOn(row: { networkId?: string }, networkId: string): boolean {
  return row.networkId?.toLowerCase() === networkId.toLowerCase()
}

export function notElsewhere(row: { networkId?: string }, networkId: string): boolean {
  return !row.networkId || stampedOn(row, networkId)
}
