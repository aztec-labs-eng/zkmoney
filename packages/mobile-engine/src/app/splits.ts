// Splitting a bill as its requester, over the signed-in account's Session
// (internal-docs/mobile/README.md, "Splitting a bill"): the split form, a split's page and the
// other ways to get paid, each the web's flow over the same Stores.
import {
  derived,
  liveStore,
  memoryStore,
  selectContactDirectory,
  type PayMethod,
  type ReadonlyStore,
  type RecordSet,
  type Session,
} from "@obsidion/front-core/headless"
import { verifyTag } from "@obsidion/wallet-features/flows/contacts/registryResolution"
import { feedSources } from "@obsidion/wallet-features/flows/feedSources"
import type { ClaimSources } from "@obsidion/wallet-features/flows/notifications/notificationText"
import { savePayDetails } from "@obsidion/wallet-features/flows/payDetails/payDetails"
import { tokenDecimals } from "@obsidion/wallet-features/flows/splits/splitFlow"
import { openSplitPageFlow } from "@obsidion/wallet-features/flows/splits/splitPageFlow"
import { createSplit } from "@obsidion/wallet-features/flows/splits/splits"
import type { BridgedStores, SplitRequests } from "../protocol"
import {
  bankFormats,
  payWayChoices,
  payWaysOf,
  payWaysPublishing,
  removePayWay,
  savePayWay,
} from "./payWays"
import { openSplitForms } from "./splitForm"
import { openSplitPages } from "./splitPage"

type SplitStoreName = "splitForm" | "splitPage" | "payWays"

/** The split Stores, which a page without split bills refuses. */
export const SPLIT_STORES: ReadonlySet<string> = new Set<SplitStoreName | "linkSplit">([
  "splitForm",
  "splitPage",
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
  close(): void
}

/** What words a payer's claim on a split's share in the bell. */
export const splitClaims = (session: Session): ReadonlyStore<ClaimSources> => {
  const none = memoryStore(NONE).readonly
  return derived(
    [
      session.payDetails?.view ?? none,
      session.splits?.view ?? none,
      session.contacts?.view ?? none,
    ],
    (details, splits, book) => ({
      methods: details.records[0]?.methods ?? NO_METHODS,
      splits: splits.records,
      contacts: selectContactDirectory(book).contacts,
    }),
  )
}

const NONE: RecordSet<never> = { records: [], loaded: true, failed: false }
const NO_METHODS: readonly PayMethod[] = []

function build(session: Session) {
  const none = memoryStore(NONE).readonly
  const details = session.payDetails?.view ?? none
  const methods = derived([details], (set) => set.records[0]?.methods ?? NO_METHODS)
  const contacts = derived(
    [session.contacts?.view ?? none],
    (book) => selectContactDirectory(book).contacts,
  )
  const form = openSplitForms({
    flow: {
      create: (split) => createSplit(session, split),
      decimals: (signal) => tokenDecimals(session, signal),
      registered: async (tag) => (await verifyTag(session.page, tag)) !== null,
      telemetry: session.page.platform.telemetry,
    },
    ownTag: derived([session.identity], (identity) => identity.value?.handle),
    contacts,
    saved: derived([methods], (ways) => ways.map((way) => way.id)),
  })
  const pages = openSplitPages({
    records: session.splits?.view ?? none,
    // Every transfer, where `session.feed` lists Home's newest 10: a paid share needs its receive past that.
    feed:
      session.feedBase && session.accountSync
        ? feedSources(session.feedBase, session.accountSync.transactions)
        : session.feed,
    methods,
    contacts,
    // A saved cancel marks the page cancelled. The app leaves it once `cancel` settles.
    flow: (index, unsent, cancelled) =>
      openSplitPageFlow({ session, index, unsent }, () => ({ cancelled })),
    unsent: form.unsent,
  })
  const choices = payWayChoices(navigator.languages)
  // Its own Store, so an Operation that changes nothing here posts no new ways.
  const publishing = derived([details, session.operations.view], (set, operations) =>
    payWaysPublishing(set, operations.records),
  )
  const payWays = derived([details, publishing], (set, going) => payWaysOf(set, going, choices))
  return { form, pages, payWays }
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
      splitForm: lazy(undefined, (b) => b.form.view),
      splitPage: lazy(undefined, (b) => b.pages.view),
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
      splitFormAction: (params) => held().form.action(params),
      splitPageAction: (params) => held().pages.action(params),
      savePayWay: ({ draft, id }) => savePayWay(save, draft, id),
      removePayWay: async ({ id }) => {
        await removePayWay(save, id)
        return null
      },
      bankFormats: async ({ country }) => bankFormats(country),
    },
    close() {
      built?.form.close()
      built?.pages.close()
    },
  }
}
