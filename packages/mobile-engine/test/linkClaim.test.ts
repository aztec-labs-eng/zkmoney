import { Network, tokenDecimalsForNetwork } from "@obsidion/core/constants"
import { memoryStore } from "@obsidion/front-core/headless"
import type { PaymentLink } from "@obsidion/wallet-features/paylink/types"
import { describe, expect, it } from "vitest"
import { linkClaimView, openLinkClaims, type LinkRead } from "../src/app/linkClaim"
import type { HeldLink } from "../src/app/links"

const HELD: HeldLink = { id: "link-1", fragment: "secret" }
const NETWORK = Network.SANDBOX
const DECIMALS = tokenDecimalsForNetwork(NETWORK)
/** The chain's time, heard by the phone at `at`. */
const TIME = { seconds: 1_000_000, at: 5_000_000 }

const link = (over: Partial<PaymentLink> = {}): PaymentLink => ({
  url: "https://zk.money/link#secret",
  fragment: "secret",
  status: "unclaimed",
  flavor: "direct",
  ...over,
})
const read = (over: Partial<LinkRead> = {}): LinkRead => ({
  held: HELD,
  link: null,
  settled: false,
  noteMissed: false,
  ...over,
})

describe("linkClaimView", () => {
  it.each<[string, LinkRead, boolean, object]>([
    ["a link still read", read(), false, { reading: true, status: "unclaimed", signedIn: false }],
    [
      "a link that doesn't decode",
      read({ refused: "unreadable", settled: true }),
      false,
      { refused: "unreadable", reading: false },
    ],
    [
      "an open link's amount, sender and window",
      read({
        settled: true,
        link: link({
          amount: "25",
          senderTag: "leo",
          memo: "Lunch",
          claimableFrom: TIME.seconds - 3_600,
          claimableUntil: TIME.seconds + 60,
        }),
      }),
      true,
      {
        reading: false,
        amount: {
          atomic: (25n * 10n ** BigInt(DECIMALS)).toString(),
          symbol: "DAI",
          decimals: DECIMALS,
        },
        senderTag: "leo",
        memo: "Lunch",
        opensAt: TIME.at,
        closesAt: TIME.at + 60_000,
        signedIn: true,
      },
    ],
    [
      "a link past its window",
      read({ settled: true, link: link({ claimableUntil: TIME.seconds - 1 }) }),
      true,
      { status: "expired" },
    ],
    [
      "a missed note and a failed claim",
      read({
        settled: true,
        noteMissed: true,
        claim: { state: "failed", failure: { code: "unknown" } },
      }),
      true,
      { noteMissed: true, claim: { state: "failed", failure: { code: "unknown" } } },
    ],
  ])("shows %s", (_, r, signedIn, view) => {
    expect(linkClaimView(r, TIME, NETWORK, signedIn)).toMatchObject({ id: HELD.id, ...view })
  })

  it("never carries the fragment", () => {
    const view = linkClaimView(
      read({ settled: true, link: link({ amount: "1" }) }),
      TIME,
      NETWORK,
      true,
    )
    expect(JSON.stringify(view)).not.toContain(HELD.fragment)
  })

  it("leaves the window out while the chain's time is unknown", () => {
    const view = linkClaimView(
      read({ settled: true, link: link({ claimableFrom: 1, claimableUntil: 2 }) }),
      undefined,
      NETWORK,
      false,
    )
    expect(view).not.toHaveProperty("opensAt")
    expect(view).not.toHaveProperty("closesAt")
    expect(view.status).toBe("unclaimed")
  })
})

describe("openLinkClaims", () => {
  it("refuses a paylink that doesn't decode, and claims nothing with no account", async () => {
    const shown = memoryStore<HeldLink | undefined>({ id: "bad", fragment: "garbage" })
    const page = memoryStore({
      config: { network: NETWORK },
      platform: { errors: { report: () => {} } },
    } as never)
    const claims = openLinkClaims({
      shown: shown.readonly,
      page: page.readonly,
      account: memoryStore(undefined).readonly,
      now: () => TIME.at,
      failed: () => ({ code: "unknown" }),
    })
    await expect.poll(() => claims.view.get()?.refused).toBe("unreadable")
    expect(claims.view.get()).toMatchObject({ id: "bad", reading: false, signedIn: false })
    await expect(claims.claim("bad")).rejects.toMatchObject({ code: "invariant" })
    shown.set(undefined)
    expect(claims.view.get()).toBeUndefined()
    claims.close()
  })
})
