import type { LinkRequest, RequestProblem } from "@obsidion/mobile-engine/protocol"
import { signedOutStep, type SignedOutStep } from "./signedOut.ts"

/** What a request link's sheet shows of the request the page holds. */
export type RequestStep =
  /** The page looks a short link up, or runs the web's checks of the request. */
  | { kind: "reading" }
  /** The link doesn't decode to a request. */
  | { kind: "refused" }
  /**
   * The checks refused the request, as the web's pay page does. On the account's own request, Share
   * link still hands out `own`, as the pay page's foot does.
   */
  | { kind: "problem"; problem: RequestProblem; own?: string }
  /** The checks failed for a reason that isn't the request's: Try again checks it again. */
  | { kind: "failed" }
  | SignedOutStep
  /** It asks for the signed-in account's own @tag: Share link hands out `link`. */
  | { kind: "own"; link: string }
  /** Send opens the pay sheet on `tag`, for `request`, as a contact's request does. */
  | {
      kind: "ready"
      tag: string
      /** Its `amount` is blank for a request for any amount, which the pay sheet asks for. */
      request: { id: string; amount: string; note?: string; requesterPin?: string }
    }

export interface RequestContext {
  /** The phone remembers an account, which Log in opens. */
  remembered: boolean
}

/** The sheet's step for `view`, the `linkRequest` Store's value. */
export function requestStep(
  view: LinkRequest | undefined,
  { remembered }: RequestContext,
): RequestStep {
  if (!view) return { kind: "reading" }
  if (view.refused) return { kind: "refused" }
  if (view.problem)
    return { kind: "problem", problem: view.problem, ...(view.own && { own: view.own.link }) }
  if (view.failed) return { kind: "failed" }
  if (view.reading) return { kind: "reading" }
  const signedOut = signedOutStep(view, remembered)
  if (signedOut) return signedOut
  if (view.own) return { kind: "own", link: view.own.link }
  const { tag, pay } = view
  if (!tag || !pay) return { kind: "reading" }
  const { requestId, requesterPin } = pay
  return {
    kind: "ready",
    tag,
    request: {
      id: requestId,
      amount: view.amount ?? "",
      ...(view.note && { note: view.note }),
      ...(requesterPin && { requesterPin }),
    },
  }
}
