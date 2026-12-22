import { fmt } from "../fmt"
import type { RequestLinkProblem } from "../flows/requests/requestLink"
import { recipientNotUpgradedCopy } from "../migration/upgradeCopy"
import type { RequesterMismatch } from "./accountlessRequestErrors"
import copy from "./RequestLandingScreen/RequestLandingScreen.copy"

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

export const refusesRequester = (problem: PayProblem) =>
  Object.values(MISMATCH_PROBLEM).includes(problem)

export const payProblemCopy = (problem: PayProblem, tag: string): string =>
  problem === "notUpgraded"
    ? recipientNotUpgradedCopy.payPageHint
    : fmt(copy.problems[problem], { tag })
