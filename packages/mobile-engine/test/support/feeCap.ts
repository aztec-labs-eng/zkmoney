import { memoryStore, type QueryEntry, type QueryState } from "@obsidion/front-core/headless"

/** Front-core's read of whether fees are above the ClaimFPC's cap: it answers `above`, or fails with it. */
export function feeCap(above: boolean | Error): QueryEntry<boolean> {
  const { readonly } = memoryStore<QueryState<boolean>>({ status: "pending", refreshing: false })
  return {
    ...readonly,
    name: "sponsoredFeeCap",
    read: () => (above instanceof Error ? Promise.reject(above) : Promise.resolve(above)),
    refresh: () => {},
  }
}
