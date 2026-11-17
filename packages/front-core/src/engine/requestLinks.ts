/**
 * Opens the request a link asks a signed-in payer to pay, as the web wallet's pay page does
 * (`RequestLandingScreen.tsx`), with the payee checks of its Ethereum route
 * (`accountlessRequest.ts`): the payee must be reachable now, and still be the account the link
 * pins.
 */
import { bestEffort, WalletError, type ErrorCode } from "@obsidion/core/errors"
import type { RequestInlinePacket } from "../core/paymentRequest/requestInlineCodec"
import {
  MISMATCH_PROBLEM,
  pinsRequester,
  readRequestLink,
  validateRequestPacket,
  type PayProblem,
  type RequesterMismatch,
  type RequestLinkParts,
} from "../core/paymentRequest/requestLinkChecks"
import type { RegistryTagResolution } from "../core/services/RegistryTagResolver"
import { payableRecipient } from "../oxide/registryTagResolution"
import { within } from "./runtime"

/** How long a refusal waits to say why, so the payer soon reads not to pay. */
export const MISMATCH_REASON_TIMEOUT_MS = 8_000

export interface RequestLinksDeps {
  /** What a link names the wallet's rollup by: its address. */
  rollupAddress: string
  /** The wallet's L2 token, which a link must ask for. */
  l2Token: string
  /** The tag's record as a payment would reach it: read over a fresh manifest. */
  resolveTag(tag: string): Promise<RegistryTagResolution>
  /** Every L2 address `account`'s record named in the active deployment's life. */
  addressHistory(account: string): Promise<readonly string[]>
}

/** A request to pay. `standing`: a bare pay page's, built here for any amount. */
export interface OpenedRequest {
  packet: RequestInlinePacket
  standing: boolean
}

/**
 * Why a payer with an account can't pay a link: a `PayProblem` other than `legacyUnverifiable`,
 * since that payer pays a legacy link in their own token, or `unreadable`: the link carries no
 * request, or one for another payee than its page's.
 */
export type RequestLinkRefusal = Exclude<PayProblem, "legacyUnverifiable"> | "unreadable"

export type RequestLinkOpening = { request: OpenedRequest } | { problem: RequestLinkRefusal }

export interface RequestLinks {
  /**
   * The request a link carries, or why it can't be paid. A link's own checks come first, so an
   * expired link never reaches the registry. Rejects with `contact.unavailable` when the payee's
   * record can't be read.
   */
  open(link: RequestLinkParts, now: number): Promise<RequestLinkOpening>
}

/** The registry's refusals of a payee, each a problem the link shows. */
const PAYEE_PROBLEM: Partial<Record<ErrorCode, RequestLinkRefusal>> = {
  "contact.notUpgraded": "notUpgraded",
  "contact.unregistered": "unknownPayee",
}

export function createRequestLinks(deps: RequestLinksDeps): RequestLinks {
  const resolve = (tag: string) =>
    deps.resolveTag(tag).catch((cause: unknown) => {
      throw new WalletError("contact.unavailable", `@${tag}`, { cause })
    })

  /**
   * Whether `account`'s record named the pinned address at any point in the active deployment's
   * life. A failed or slow read still refuses: the mismatch is known, only its cause is not.
   */
  async function mismatchReason(account: string, pin: string): Promise<RequesterMismatch> {
    const history = await bestEffort(
      "contact.requestMismatch",
      within(deps.addressHistory(account), "address history", { ms: MISMATCH_REASON_TIMEOUT_MS }),
    )
    if (!history) return "unknown"
    return history.some((recorded) => pinsRequester(pin, recorded)) ? "moved" : "otherOwner"
  }

  return {
    async open(link, now) {
      const read = readRequestLink(link)
      if (!read) return { problem: "unreadable" }
      const { packet, standing } = read
      const problem = standing
        ? null
        : validateRequestPacket(
            packet,
            {
              rollupAddress: deps.rollupAddress,
              l2Token: deps.l2Token,
              requireTokenAddress: false,
            },
            now,
          )
      // A payer with an account pays a legacy link in their own token.
      if (problem && problem !== "legacyUnverifiable") return { problem }
      const resolution = await resolve(packet.requesterTag)
      let payee
      try {
        payee = payableRecipient(packet.requesterTag, resolution)
      } catch (e) {
        const refused = e instanceof WalletError ? PAYEE_PROBLEM[e.code] : undefined
        if (refused) return { problem: refused }
        throw e
      }
      // The tag must still name the account the request was made for, or the funds go to its new one.
      const pin = packet.requesterAddress ?? packet.requesterPin
      if (pin && !pinsRequester(pin, payee.l2Address)) {
        return { problem: MISMATCH_PROBLEM[await mismatchReason(payee.account, pin)] }
      }
      return { request: read }
    },
  }
}
