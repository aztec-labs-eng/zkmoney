import type { Pace } from "@obsidion/core/cadence"
import { WalletError } from "@obsidion/core/errors"
import {
  shortLinkLookup,
  type RequestLinkOpening,
  type RequestLinks,
  type ShortLinkLookup,
  type ShortLinkLookupStore,
} from "@obsidion/front-core"
import type { EngineRequestOpening } from "../protocol"
import type { LinkReader, RequestTarget } from "./links"

/** What the app sees of an opening: the request's terms, as the link holds them. */
function shown(opening: RequestLinkOpening): EngineRequestOpening {
  if ("problem" in opening) return opening
  const { packet, standing } = opening.request
  const pin = packet.requesterAddress ?? packet.requesterPin
  return {
    request: {
      tag: packet.requesterTag,
      ...(packet.amountAtomic > 0n && {
        // A link without decimals is read as 6, as the codec defines.
        amount: { atomic: packet.amountAtomic.toString(), decimals: packet.tokenDecimals ?? 6 },
      }),
      ...(packet.note && { note: packet.note }),
      requestId: packet.requestId,
      ...(pin && { requesterPin: pin }),
      standing,
    },
  }
}

/** Where a short link's lookup ended. Rejects once `signal` aborts, which stops the lookup. */
function lookedUp(
  lookup: ShortLinkLookupStore,
  signal: AbortSignal,
): Promise<Exclude<ShortLinkLookup, { status: "looking" }>> {
  return new Promise((resolve, reject) => {
    let stop = () => {}
    const end = () => {
      stop()
      signal.removeEventListener("abort", aborted)
    }
    const aborted = () => {
      end()
      reject(new WalletError("aborted", "another link opened in its place"))
    }
    const check = () => {
      const found = lookup.get()
      if (found.status === "looking") return
      end()
      resolve(found)
    }
    if (signal.aborted) return aborted()
    signal.addEventListener("abort", aborted)
    stop = lookup.subscribe(check)
    check()
  })
}

/**
 * The request `target` asks the signed-in account to pay, or why it can't. A short link is looked
 * up on chain first, every 5 s, and is pending when its transaction has not landed in ten minutes.
 */
export async function requestToPay(
  target: RequestTarget,
  deps: {
    links: Pick<RequestLinks, "open">
    reader: Pick<LinkReader, "resolveShortRequest">
    pace: Pick<Pace, "after" | "mark">
    now: () => number
    /** Aborts once another link opens or the app closes this one. */
    signal: AbortSignal
  },
): Promise<EngineRequestOpening> {
  if ("parts" in target) return shown(await deps.links.open(target.parts, deps.now()))
  const { seed } = target
  const lookup = shortLinkLookup(deps, () => deps.reader.resolveShortRequest(seed))
  const found = await lookedUp(lookup, deps.signal)
  if (found.status !== "found") return { pending: true }
  return shown(await deps.links.open({ fragment: found.fragment }, deps.now()))
}
