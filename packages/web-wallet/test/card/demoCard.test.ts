// @vitest-environment node
/** The `?demo=card` fake meets the cardholder and vault contracts that the card services meet. */
import { describe } from "vitest"
import { cardVaultsContract } from "../../../front-core/test/card/cardVaultsContract"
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

describe("the demo card vaults", () => {
  cardVaultsContract(async () => {
    let clock = Date.now()
    const demo = demoCard("approved", { now: () => clock })
    const { cardId } = await (await demo.ports.cardholder.ready()).issueCard()
    return {
      vaults: await demo.ports.vaults.ready(),
      cardId,
      passDelay: async (withdrawableAt) => void (clock = withdrawableAt),
    }
  })
})
