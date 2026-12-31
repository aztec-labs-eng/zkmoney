/** What a paid request's row says. */
import { expect, it } from "vitest"
import type { PaymentRequest, SplitRecord } from "@obsidion/front-core/headless"
import copy from "../../../src/activity/paidLinkFace.copy"
import { fmt } from "../../../src/fmt"
import { paidLinkFace } from "../../../src/flows/activity/paidLinkFace"

const shares = [{ payer: { name: "Cleo" } }, { payer: { open: true } }, { payer: { tag: "bo" } }]
const read = [{ index: 1, shares }] as unknown as SplitRecord[]
const face = (share: number, over: Partial<PaymentRequest>, splits = read) =>
  paidLinkFace({ split: { index: 1, share }, note: "Dinner", ...over } as PaymentRequest, [], {
    methods: [],
    splits,
    contacts: [],
  })
const paidByDeposit = { sipaAddress: "0xsipa" }

it("names a share a deposit paid by whose it is, and never as its payer", () => {
  const cleos = fmt(copy.share, { name: "Cleo" })
  expect(face(0, { paidByDeposit })).toEqual({ title: cleos, detail: "Dinner", outside: false })
  expect(face(1, { paidByDeposit })).toEqual({ title: copy.someoneViaLink, outside: false })
  expect(face(0, {})).toEqual({ title: "Cleo", outside: false })
})

it("names a tagged share while the splits are unread", () => {
  const tagged = { contactTag: "bo", paidByDeposit }
  expect(face(2, tagged, [])).toEqual(face(2, tagged))
})
