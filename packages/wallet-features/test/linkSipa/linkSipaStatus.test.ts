import { describe, expect, it } from "vitest"
import type { LinkSipaRead } from "@obsidion/front-core/headless"
import { linkBuysTag, linkSipaSplit, linkSipaStatus } from "../../src/linkSipa/linkSipaStatus"

const DAI = 10n ** 18n
const ticket = {
  threshold: (3n * DAI).toString(),
  schedule: { fee: (DAI / 2n).toString(), minDeposit: "0" },
}
const read = (over: Partial<LinkSipaRead> = {}): LinkSipaRead => ({
  amount: 10n * DAI,
  claimed: false,
  expiry: 2_000n,
  now: 1_000n,
  ticket,
  ...over,
})

describe("linkSipaStatus", () => {
  it.each([
    ["a funded link before its expiry", read(), "claimable"],
    ["a claimed link, whatever it still holds", read({ claimed: true }), "claimed"],
    ["a link at its expiry", read({ now: 2_000n }), "expired"],
    ["a link nobody paid yet", read({ amount: 0n }), "empty"],
    ["an expired link nobody paid", read({ amount: 0n, now: 3_000n }), "expired"],
  ] as const)("%s is %s", (_name, value, status) => {
    expect(linkSipaStatus(value)).toBe(status)
  })
})

describe("what a link pays a signup", () => {
  it("splits the link into the tag's fee and the rest", () => {
    expect(linkSipaSplit(read())).toEqual({
      amount: 10n * DAI,
      fee: DAI / 2n,
      kept: (19n * DAI) / 2n,
    })
  })

  it.each([
    ["no read yet", undefined],
    ["a funder the claim server takes no ticket from", read({ ticket: null })],
    ["a balance under the ticket threshold", read({ amount: 3n * DAI - 1n })],
    ["a claimed link", read({ claimed: true })],
    ["an expired link", read({ now: 2_000n })],
    [
      "a balance under the signed minimum deposit",
      read({
        ticket: {
          ...ticket,
          schedule: { fee: ticket.schedule.fee, minDeposit: (10n * DAI).toString() },
        },
      }),
    ],
  ] as const)("pays nothing for %s", (_name, value) => {
    expect(linkSipaSplit(value)).toBeUndefined()
  })

  it("buys a tag from the threshold up", () => {
    expect(linkBuysTag(read({ amount: 3n * DAI }))).toBe(true)
    expect(linkBuysTag(read({ amount: 3n * DAI - 1n }))).toBe(false)
  })
})
