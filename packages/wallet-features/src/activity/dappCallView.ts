/** How a connected dapp's transaction reads: the site that asked, and the calls it ran. */
import type { DappCallPayload } from "@obsidion/front-core/headless"
import { fmt } from "../fmt"
import copy from "./dappCall.copy"

/** The site's host, as the user saw it on the connection card; the origin itself if unparsable. */
export function dappSite(origin: string): string {
  return URL.canParse(origin) ? new URL(origin).host : origin
}

/** The calls by function name: one, or the first and how many more. */
export function dappCallNames(calls: DappCallPayload["calls"]): string {
  const [first, ...rest] = calls.map((c) => c.functionName ?? copy.unnamed)
  if (first === undefined) return copy.unnamed
  return rest.length === 0 ? first : fmt(copy.more, { first, count: rest.length })
}

/** The operation's one line, e.g. "swap for app.example". */
export function dappCallSummary(payload: Pick<DappCallPayload, "origin" | "calls">): string {
  return fmt(copy.summary, { calls: dappCallNames(payload.calls), site: dappSite(payload.origin) })
}
