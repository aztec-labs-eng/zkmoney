/** What Home's claim sheet offers of one stashed link, off its flow's state and the page's claims. */
import { describe, expect, it } from "vitest"
import type { ClaimsState } from "@obsidion/front-core/headless"
import { selectClaimOffer, type ClaimOffer } from "../../src/paylink/claimOffer"
import { errorCatalog } from "../../src/errorCatalog"
import errorWords from "../../src/errorCatalog.copy"
import { PAYLINK_CLAIM_MARGIN_SECONDS } from "../../src/paylink/claimWindow"
import type { PaymentLink } from "../../src/paylink/types"

const FRAGMENT = "fragment"
const NOW = 1_000_000
const LINK: PaymentLink = {
  url: `https://wallet.zk.money/link#${FRAGMENT}`,
  fragment: FRAGMENT,
  amount: "25",
  status: "unclaimed",
  flavor: "direct",
  claimableFrom: NOW - 3600,
  claimableUntil: NOW + 3600,
}
type Inputs = Parameters<typeof selectClaimOffer>[0]
const READ: Inputs["state"] = { link: LINK, seedOnly: false, readSettled: true, noteMissed: false }
const claims = (patch: Partial<ClaimsState> = {}): Inputs["claims"] => ({
  running: new Set(),
  declined: new Set(),
  reasons: new Map(),
  ...patch,
})
const offer = (patch: Partial<Inputs>) =>
  selectClaimOffer({
    state: READ,
    chainNow: NOW,
    claims: claims(),
    fragment: FRAGMENT,
    refused: false,
    ...patch,
  })
/** The outputs a case pins, the link by the fields it names. */
type Pinned = Omit<Partial<ClaimOffer>, "link"> & { link?: Partial<PaymentLink> | null }
const read = (state: Partial<Inputs["state"]>, link: Partial<PaymentLink> = {}) => ({
  state: { ...READ, ...state, link: { ...LINK, ...link } },
})

describe("selectClaimOffer", () => {
  it.each<[string, Partial<Inputs>, Pinned]>([
    [
      "offers the claim once a read here finds the window open",
      {},
      {
        loading: false,
        claimWait: 0,
        offeredWait: 0,
        offerRetry: false,
        tapOnly: false,
        running: false,
        failure: undefined,
        tried: false,
        windowStatus: undefined,
      },
    ],
    [
      "counts down to the window and its proving margin",
      read({}, { claimableFrom: NOW }),
      {
        claimWait: PAYLINK_CLAIM_MARGIN_SECONDS,
        offeredWait: PAYLINK_CLAIM_MARGIN_SECONDS,
        windowStatus: "notYet",
      },
    ],
    [
      "reads the window as unknown until the chain time is",
      { chainNow: undefined },
      { claimWait: undefined, offeredWait: undefined, windowStatus: "checking" },
    ],
    [
      "offers nothing off this tab's earlier read alone",
      read({ seedOnly: true }),
      { claimWait: 0, offeredWait: undefined, offerRetry: false, windowStatus: "checking" },
    ],
    [
      "offers a retry and no claim once the reads stop without the note",
      read({ noteMissed: true }),
      { claimWait: 0, offeredWait: undefined, offerRetry: true, windowStatus: "checking" },
    ],
    [
      "is loading while the reads are out with no amount",
      read({ readSettled: false }, { amount: undefined }),
      { loading: true, offerRetry: false },
    ],
    [
      "is not loading once the reads stop without the note or an amount",
      read({ noteMissed: true }, { amount: undefined }),
      { loading: false, offerRetry: true },
    ],
    [
      "shows an amount the reads already have while they are still out",
      read({ readSettled: false }),
      { loading: false },
    ],
    [
      "is not loading a closed link while the reads are out",
      read({ readSettled: false }, { amount: undefined, status: "claimed" }),
      { loading: false, tapOnly: true },
    ],
    [
      "leaves only the tap once the reads stop without the window",
      read({}, { claimableFrom: undefined }),
      { tapOnly: true, claimWait: undefined, windowStatus: "checking" },
    ],
    [
      "keeps the automatic claim while the reads are still out with no window",
      read({ readSettled: false }, { claimableFrom: undefined }),
      { tapOnly: false, claimWait: undefined, windowStatus: "checking" },
    ],
    ["leaves an email link to the tap", read({}, { flavor: "email" }), { tapOnly: true }],
    [
      "reads a link past its window as expired, with nothing but the tap",
      read({ noteMissed: true }, { claimableUntil: NOW - 1 }),
      { link: { status: "expired" }, tapOnly: true, offerRetry: false, loading: false },
    ],
    [
      "counts a claim of the link in flight as tried",
      { claims: claims({ running: new Set([FRAGMENT]) }) },
      { running: true, tried: true },
    ],
    [
      "counts a claim the user declined as tried",
      { claims: claims({ declined: new Set([FRAGMENT]) }) },
      { running: false, tried: true },
    ],
    ["counts a claim refused for good as tried", { refused: true }, { tried: true }],
    [
      "says why the link's claim failed in its code's words",
      { claims: claims({ reasons: new Map([[FRAGMENT, "registration.fundingUncovered"]]) }) },
      { failure: errorWords["registration.fundingUncovered"], tried: false },
    ],
    [
      "says the unknown failure's words for a code a person never reads",
      { claims: claims({ reasons: new Map([[FRAGMENT, "invariant"]]) }) },
      { failure: errorCatalog.unknown.words, tried: false },
    ],
    [
      "leaves the link untried by another link's claims",
      {
        claims: claims({
          running: new Set(["other"]),
          declined: new Set(["other"]),
          reasons: new Map([["other", "registration.fundingUncovered"]]),
        }),
      },
      { running: false, failure: undefined, tried: false },
    ],
    [
      "has no link and offers nothing before the sheet is seeded",
      { state: { ...READ, link: null } },
      {
        link: null,
        loading: false,
        claimWait: undefined,
        offerRetry: false,
        tapOnly: false,
        windowStatus: "checking",
      },
    ],
  ])("%s", (_, patch, expected) => {
    expect(offer(patch)).toMatchObject(expected)
  })
})
