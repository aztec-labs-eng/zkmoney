import { waitForRegistrationMessage } from "@obsidion/sdk"
import * as actual from "../../../../front-core/src/engine/sponsorship/sponsoredRail"
import { credentialFixture } from "./credential-read"
export * from "../../../../front-core/src/engine/sponsorship/sponsoredRail"

type Needs = Parameters<typeof actual.sponsoredRail>[0]

// The demo has no wallet, account or contract service to ready.
const ready = { ready: async () => ({}) }
const demoNeeds = { wallet: ready, account: ready, contractService: ready } as unknown as Needs

/** Under a credential fixture the account rides the sponsored rail, as a registered one does. */
export const sponsoredRail: typeof actual.sponsoredRail = (needs, session, rail) =>
  credentialFixture()
    ? actual.sponsoredRail(demoNeeds, session, {
        read: async () => false,
        imported: waitForRegistrationMessage,
      })
    : actual.sponsoredRail(needs, session, rail)
