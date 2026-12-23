import { expect, it } from "vitest"
import copy from "../../src/splits/SplitScreen/SplitScreen.copy"
import { codeWords, shareLine, type ShareWords } from "../../src/splits/shareWords"
import { fmt } from "../../src/fmt"

const line = (first: string, second: string) => fmt(copy.line, { first, second })
const bank = { name: "Bank transfer", inline: "bank transfer" }
const share = (over: Partial<ShareWords>) =>
  shareLine({ status: "owed", tag: "ada", amount: "$31.00", even: true, ...over })
const tag = fmt(copy.tag, { tag: "ada" })

it("says how a share was paid, or what its payer still has to do", () => {
  expect(share({ status: "paid", at: "12:00" })).toBe(line(tag, "12:00"))
  expect(share({ status: "paid", via: "wallet", at: "12:00" })).toBe(
    line(copy.cryptoWallet, "12:00"),
  )
  expect(share({ status: "paidOutside", method: bank })).toBe(line(bank.name, copy.confirmedByYou))
  expect(share({ status: "paidOutside" })).toBe(copy.confirmedByYou)
  expect(share({ status: "claimed", method: bank })).toBe(
    fmt(copy.saysPaid, { method: bank.inline }),
  )
  expect(share({ status: "claimed", method: bank, even: false })).toBe(
    fmt(copy.saysPaidAmount, { amount: "$31.00", method: bank.inline }),
  )
  expect(share({ status: "claimed" })).toBe(copy.saysPaidAnotherWay)
  expect(share({ status: "declined" })).toBe(line(tag, copy.declined))
  expect(share({})).toBe(line(tag, copy.hasntPaid))
})

it("names the share or the payer's own amount, and the other ways only where shown", () => {
  expect(codeWords("$31.00", false)).toEqual({
    title: copy.scanToPayShare,
    body: fmt(copy.eachPaysNoWays, { each: "$31.00" }),
  })
  expect(codeWords(undefined, true)).toEqual({ title: copy.scanToPayYours, body: copy.ownAmount })
})
