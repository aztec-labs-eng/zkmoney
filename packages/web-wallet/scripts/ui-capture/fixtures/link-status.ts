import * as actual from "@obsidion/wallet-features/flows/paylink/linkStatus"
import { fixtureState } from "./control"
export * from "@obsidion/wallet-features/flows/paylink/linkStatus"

const unbuilt = { ready: async () => ({}) }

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
