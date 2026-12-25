import * as actual from "../../../../front-core/src/engine/sponsorship/withdrawalCapacity"
import { credentialFixture } from "./credential-read"
export * from "../../../../front-core/src/engine/sponsorship/withdrawalCapacity"

/** What an open sponsor policy and the token let one transaction carry. */
const CAPACITY = 8

/** Under a credential fixture the sponsor carries several messages; the demo has no chain to ask. */
export const withdrawalCapacity: typeof actual.withdrawalCapacity = (needs, session, rail) =>
  credentialFixture()
    ? session.page.query<[], number>("withdrawalCapacity", { load: async () => CAPACITY })()
    : actual.withdrawalCapacity(needs, session, rail)
