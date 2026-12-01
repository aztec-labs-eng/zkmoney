import * as actual from "@obsidion/wallet-features/flows/paylink/linkStatus"
import { fixtureState } from "./control"
export * from "@obsidion/wallet-features/flows/paylink/linkStatus"

/** Stands in for a wallet the capture never builds: the fixture's link read touches no chain. */
const unbuilt = { ready: async () => ({}) }

/** The real status read, over the fixture's link read while a fixture is active. */
export const readLinkStatus: typeof actual.readLinkStatus = (session, ...rest) =>
  actual.readLinkStatus(
    fixtureState()
      ? ({
          page: session.page,
          wallet: unbuilt,
          contractService: unbuilt,
        } as unknown as typeof session)
      : session,
    ...rest,
  )
