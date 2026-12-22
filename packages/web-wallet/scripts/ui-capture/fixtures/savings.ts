import { memoryStore } from "@obsidion/front-core"
import { DEMO_COMPLETE_ADDRESS } from "../../../src/dev/demoFixtures"
import * as actual from "../../../../front-core/src/engine/balances/savingsLine"
import { savingsFixture } from "./savings-seed"
export * from "../../../../front-core/src/engine/balances/savingsLine"

type Account = Parameters<typeof actual.savingsLine>[1]

const account = memoryStore({
  status: "ready",
  value: { getCompleteAddress: () => DEMO_COMPLETE_ADDRESS },
}).readonly as unknown as Account

export const savingsLine: typeof actual.savingsLine = (session, owner, balances) =>
  actual.savingsLine(session, savingsFixture() ? account : owner, balances)
