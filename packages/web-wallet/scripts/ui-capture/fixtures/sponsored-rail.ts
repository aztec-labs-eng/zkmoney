import { fixed } from "@obsidion/front-core"
import { waitForRegistrationMessage } from "@obsidion/sdk"
import * as actual from "../../../../front-core/src/engine/sponsorship/sponsoredRail"
import { credentialFixture } from "./credential-read"
export * from "../../../../front-core/src/engine/sponsorship/sponsoredRail"

type Needs = Parameters<typeof actual.sponsoredRail>[0]

// The demo builds no wallet, account or contract service, and the read below uses none.
const demoNeeds: Needs = {
  wallet: fixed("wallet", {} as never),
  account: fixed("account", {} as never),
  contractService: fixed("contractService", {} as never),
}

/** Enough messages for one transaction to carry the demo tier's limit. */
const WITHDRAWAL_CAPACITY = 8

/** Under a credential fixture the account rides the sponsored rail, as a registered one does. */
export const sponsoredRail: typeof actual.sponsoredRail = (needs, session, rail) =>
  credentialFixture()
    ? actual.sponsoredRail(demoNeeds, session, {
        read: async () => ({ pending: false, withdrawalCapacity: WITHDRAWAL_CAPACITY }),
        imported: waitForRegistrationMessage,
      })
    : actual.sponsoredRail(needs, session, rail)
