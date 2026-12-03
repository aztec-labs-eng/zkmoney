import type { LinkRequest, RequestProblem } from "@obsidion/mobile-engine/protocol"

/** What a request link's sheet shows of the request the page holds. */
export type RequestStep =
  /** The page looks a short link up, or runs the web's checks of the request. */
  | { kind: "reading" }
  /** The link doesn't decode to a request. */
  | { kind: "refused" }
  /** The checks refused the request, as the web's pay page does. */
  | { kind: "problem"; problem: RequestProblem }
  /** The checks failed for a reason that isn't the request's: Try again checks it again. */
  | { kind: "failed" }
  /** Log in as the account the phone remembers, then Send. */
  | { kind: "logIn" }
  /** No account to send from: the browser pays it, when the link came from one. */
  | { kind: "noAccount" }
  /** It asks for the signed-in account's own @tag. */
  | { kind: "own" }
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
  if (view.problem) return { kind: "problem", problem: view.problem }
  if (view.failed) return { kind: "failed" }
  if (view.reading) return { kind: "reading" }
  if (!view.signedIn) return { kind: remembered ? "logIn" : "noAccount" }
  if (view.own) return { kind: "own" }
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
