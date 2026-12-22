import { useCallback } from "react"
import { WalletError, type ReadonlyStore } from "@obsidion/front-core"
import * as actual from "@obsidion/front-core/react"
import { DEMO_L2_ADDRESS } from "../../../src/dev/demoFixtures"
import { useSession } from "../../../src/session/session"
import { fixtureState } from "./control"
import { TOKEN_INFO, ROLLUP } from "./data"
export * from "@obsidion/front-core/react"

const unavailable = () => {
  throw new WalletError("invariant", "Unmocked contract operation in a UI capture")
}
const opaque = new Proxy({}, { get: (_target, key) => (key === "then" ? undefined : unavailable) })
const node = {
  getBlockNumber: async () => 1,
  getBlockData: async () => ({
    header: { globalVariables: { blockNumber: 1, timestamp: Math.floor(Date.now() / 1000) } },
  }),
}
const wallet = new Proxy(
  { node, networkId: ROLLUP },
  {
    get: (target, key) =>
      key === "node" || key === "networkId"
        ? target[key]
        : key === "then"
        ? undefined
        : unavailable,
  },
)
const address = { toString: () => DEMO_L2_ADDRESS }
const account = { address, getAddress: () => address }
const tokenService = {
  fetchTokenInformation: async () => TOKEN_INFO,
  metadata: TOKEN_INFO,
}
const ready: Record<string, unknown> = {
  wallet,
  account,
  token: tokenService,
  teeSigner: opaque,
  contractService: opaque,
}
const built = Object.fromEntries(
  Object.entries(ready).map(([name, value]) => [name, { status: "ready", value }]),
)
export const useStore = ((store: ReadonlyStore<unknown>, select?: (v: unknown) => unknown) => {
  const { page } = useSession()
  const named = (store as { name?: string }).name
  const fake = !fixtureState()
    ? undefined
    : store === page.networkId
    ? ROLLUP
    : named !== undefined
    ? built[named]
    : undefined
  const shown = useCallback(
    (value: unknown) => {
      const state = fake ?? value
      return select ? select(state) : state
    },
    [fake, select],
  )
  return actual.useStore(store, shown)
}) as typeof actual.useStore
