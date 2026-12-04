// @vitest-environment node
/** The `?demo=card` fake meets the cardholder contract that the card services meet. */
import { describe } from "vitest"
import { demoCard } from "../../src/dev/demoCard"
import { cardholderContract } from "./cardholderContract"

describe("the demo cardholder service", () => {
  cardholderContract(async () => {
    const demo = demoCard("new", { now: Date.now })
    return {
      service: await demo.ports.cardholder.ready(),
      decide: async (approved) => demo.decide(approved),
    }
  })
})
