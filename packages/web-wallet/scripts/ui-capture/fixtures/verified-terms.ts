import * as actual from "@obsidion/sdk"
import { DEMO_DEPOSIT_FEE, DEMO_PORTAL, DEMO_TX_AMOUNT_CAP } from "../../../src/dev/fakeL1Rpc"
import { fixtureState } from "./control"
export * from "@obsidion/sdk"

/**
 * A factory's row, which the demo's L1 does not serve, at the demo row's terms under a flow
 * fixture: the verified factory's quote reads it. The intent rows go to the demo's L1.
 */
export const readSipaPortalTerms: typeof actual.readSipaPortalTerms = (client, route) =>
  fixtureState() && typeof route.rowKey === "string"
    ? Promise.resolve({
        portal: DEMO_PORTAL,
        token: route.token,
        depositFee: DEMO_DEPOSIT_FEE,
        txAmountCap: DEMO_TX_AMOUNT_CAP,
      })
    : actual.readSipaPortalTerms(client, route)
