/**
 * `not_upgraded`: the tag is registered on a rollup this network has cut over from. `failed`: the
 * Registry could not be read.
 */
export type InlineResolveStatus = "resolving" | "found" | "not_found" | "not_upgraded" | "failed"

export interface InlineResolveResult {
  tag: string
  status: InlineResolveStatus
  /** Set only when `status === "found"`. Cached so the save step doesn't have
   *  to re-resolve. */
  address?: string
}
