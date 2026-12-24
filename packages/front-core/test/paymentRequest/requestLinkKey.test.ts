import { expect, it } from "vitest"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { requestLinkKey } from "../../src/core/paymentRequest/requestLinkKey"

// A changed derivation strands every link already published: no device finds it again.
it("derives the seed every published request link is under", () => {
  const seeds = [0, 1].map((index) =>
    Buffer.from(requestLinkKey(new Fr(0x1234n), index).seed).toString("hex"),
  )
  expect(seeds).toEqual(["b87a706a2148682c459d5fbb50291303", "0b094d48a933c684bcc882ace7203aed"])
})
