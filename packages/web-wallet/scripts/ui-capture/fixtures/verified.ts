import * as actual from "../../../../front-core/src/engine/balances/verifiedLine"
import { demoAccount } from "./savings"
import { verifiedFixture } from "./verified-seed"
export * from "../../../../front-core/src/engine/balances/verifiedLine"

/** The session's Verified line under the demo account, whose balance the fixture seeds. */
export const verifiedLine: typeof actual.verifiedLine = (page, owner, balances) =>
  actual.verifiedLine(page, verifiedFixture() ? demoAccount : owner, balances)
