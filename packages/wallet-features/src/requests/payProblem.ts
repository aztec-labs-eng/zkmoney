import type { RequestLinkProblem } from "../flows/requests/requestLink"
import type { RequesterMismatch } from "./accountlessRequestErrors"

/**
 * Why a pay page offers no payment. `unknownPayee`: a pay page for a tag nobody holds, such as a
 * mistyped `<tag>.zk.money`. `notUpgraded`: the payee's tag is still on a retired rollup.
 * `requesterMoved` / `requesterChanged` / `requesterMismatch`: the tag names another L2 account
 * than the link pins: the requester's own new one, another owner's, or one whose history could not
 * be read.
 */
export type PayProblem =
  | RequestLinkProblem
  | "unknownPayee"
  | "notUpgraded"
  | "requesterMoved"
  | "requesterChanged"
  | "requesterMismatch"

export const MISMATCH_PROBLEM: Record<RequesterMismatch, PayProblem> = {
  moved: "requesterMoved",
  otherOwner: "requesterChanged",
  unknown: "requesterMismatch",
}

/** A refused link offers no way on to pay, since the send sheet refuses it too. */
export const refusesRequester = (problem: PayProblem) =>
  Object.values(MISMATCH_PROBLEM).includes(problem)
