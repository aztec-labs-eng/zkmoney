// Splitting a bill as its requester, over the signed-in account's Session: the other ways to
// get paid, saved by the web's own code over the same Stores.
import {
  derived,
  liveStore,
  memoryStore,
  type ReadonlyStore,
  type RecordSet,
  type Session,
} from "@obsidion/front-core/headless"
import { savePayDetails } from "@obsidion/wallet-features/flows/payDetails/payDetails"
import type { BridgedStores, SplitRequests } from "../protocol"
import {
  bankFormats,
  payWayChoices,
  payWaysOf,
  payWaysPublishing,
  removePayWay,
  savePayWay,
} from "./payWays"

type SplitStoreName = "payWays"

/** The split Stores, which a page without split bills refuses. */
export const SPLIT_STORES: ReadonlySet<string> = new Set<SplitStoreName | "linkSplit">([
  "payWays",
  "linkSplit",
])

export interface AccountSplits {
  stores: { [S in SplitStoreName]: ReadonlyStore<BridgedStores[S]> }
  requests: {
    [M in keyof SplitRequests]: (
      params: SplitRequests[M]["params"],
    ) => Promise<SplitRequests[M]["result"]>
  }
}

const NONE: RecordSet<never> = { records: [], loaded: true, failed: false }

function build(session: Session) {
  const none = memoryStore(NONE).readonly
  const details = session.payDetails?.view ?? none
  const choices = payWayChoices(navigator.languages)
  // Its own Store, so an Operation that changes nothing here posts no new ways.
  const publishing = derived([details, session.operations.view], (set, operations) =>
    payWaysPublishing(set, operations.records),
  )
  const payWays = derived([details, publishing], (set, going) => payWaysOf(set, going, choices))
  return { payWays }
}

/**
 * The account's split work. Nothing reads the Session until the app asks for a split Store or
 * request.
 */
export function openAccountSplits(session: Session): AccountSplits {
  let built: ReturnType<typeof build> | undefined
  const held = () => (built ??= build(session))
  /** `pick`'s Store, built once something subscribes; `initial` until then. */
  const lazy = <T>(initial: T, pick: (b: ReturnType<typeof build>) => ReadonlyStore<T>) =>
    liveStore(initial, {
      whileSubscribed: (set) => {
        const store = pick(held())
        set(store.get())
        return store.subscribe(() => set(store.get()))
      },
    })
  const save = (change: Parameters<typeof savePayDetails>[1]) => savePayDetails(session, change)
  return {
    stores: {
      payWays: lazy(
        {
          loaded: false,
          ways: [],
          full: false,
          publishing: false,
          apps: [],
          defaultApp: "",
          countries: [],
        },
        (b) => b.payWays,
      ),
    },
    requests: {
      savePayWay: ({ draft, id }) => savePayWay(save, draft, id),
      removePayWay: async ({ id }) => {
        await removePayWay(save, id)
        return null
      },
      bankFormats: async ({ country }) => bankFormats(country),
    },
  }
}
