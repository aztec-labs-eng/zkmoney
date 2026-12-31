/** Who a paid request's row names. */
import { expect, it } from "vitest"
import type { PaymentRequest, SplitRecord } from "@obsidion/front-core/headless"
import { paidLinkFace } from "../../../src/flows/activity/paidLinkFace"

const shares = [{ payer: { name: "Cleo" } }, { payer: { open: true } }]
const splits = [{ index: 1, shares }] as unknown as SplitRecord[]
const face = (share: number, over: Partial<PaymentRequest>) =>
  paidLinkFace({ split: { index: 1, share }, note: "Dinner", ...over } as PaymentRequest, [], {
    methods: [],
    splits,
    contacts: [],
  })

it("names a share a deposit paid by whose it is, and never as its payer", () => {
  const paidByDeposit = { sipaAddress: "0xsipa" }
  expect(face(0, { paidByDeposit })).toEqual({ shareOf: "Cleo", note: "Dinner", outside: false })
  expect(face(1, { paidByDeposit })).toEqual({ outside: false })
  expect(face(0, {})).toEqual({ payer: "Cleo", outside: false })
})
