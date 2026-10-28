/**
 * What the feed knows of pots and groups: the pots this browser holds and started, what this device's
 * pot runs paid out as, the groups a transfer settled, and the pot money no transaction row records.
 * None of these are persistent stores yet, so they enter through `legacyStore`.
 */
import {
  legacyStore,
  type PotFeed,
  type PotMoneyRecord,
  type PotPayoutReason,
  type PotRef,
  type PotSlot,
  type ReadonlyStore,
  type Sourced,
} from "@obsidion/front-core"
import { ledgerStore } from "../../features/group/groupActions"
import { listGroups } from "../../features/group/groupStore"
import { listLinkRecords } from "../../features/paylink/linkRecords"
import { knownPotContexts } from "../../features/paylink/potRoster"
import {
  decodeSplitFragment,
  potActivityStore,
  splitMemberIndex,
} from "../../features/paylink/splitLink"
import { wallClock } from "../../lib/clock"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"

const EMPTY: PotFeed = {
  pots: [],
  money: [],
  started: [],
  runReason: new Map(),
  settled: new Map(),
  loaded: false,
}

/** The pots this browser holds, each derived once per set of link fragments. */
let potsFor: { key: string; pots: Promise<PotRef[]> } | undefined

function knownPots(fragments: string): Promise<PotRef[]> {
  if (potsFor?.key === fragments) return potsFor.pots
  const pots = knownPotContexts(accountLocalStorage).then((contexts) =>
    contexts.flatMap((pot) => {
      try {
        const params = decodeSplitFragment(pot.fragment)
        return [
          {
            potAddress: pot.potAddress,
            fragment: pot.fragment,
            ...(pot.name ?? params.name ? { name: pot.name ?? params.name } : {}),
            secret: params.secret.toString(),
          },
        ]
      } catch {
        return []
      }
    }),
  )
  potsFor = { key: fragments, pots }
  return pots
}

async function readPotFeed(): Promise<PotFeed> {
  const activity = potActivityStore()
  await activity.load()
  const links = listLinkRecords(accountLocalStorage).filter((r) => r.flavor === "split")
  const pots = await knownPots(links.map((r) => r.fragment).join(","))
  const ledger = ledgerStore()
  const settled = new Map<string, { groupId: string; name: string }>()
  for (const group of listGroups(accountLocalStorage)) {
    const view = await ledger.list(group.groupId).catch(() => null)
    for (const edge of view?.settled ?? [])
      settled.set(edge.txHash.toLowerCase(), {
        groupId: group.groupId,
        name: group.name ?? "group",
      })
  }
  const records = activity.list()
  const runReason = new Map<string, PotPayoutReason>()
  for (const r of records) if (r.kind === "run") runReason.set(r.txHash.toLowerCase(), r.reason)
  return {
    pots,
    money: records.filter((r): r is PotMoneyRecord => r.kind !== "run"),
    started: links
      .filter((r) => r.role === "created")
      .map((r) => ({ fragment: r.fragment, ...(r.name ? { name: r.name } : {}), at: r.createdAt })),
    runReason,
    settled,
    loaded: true,
  }
}

let feed: ReadonlyStore<Sourced<PotFeed>> | undefined

/** The feed's pot records. Link records carry no change signal, so they are read on the clock too. */
export function potFeedStore(): ReadonlyStore<Sourced<PotFeed>> {
  return (feed ??= legacyStore(
    {
      read: readPotFeed,
      subscribe: (onChange) => {
        const offs = [
          potActivityStore().onListChanged(onChange),
          ledgerStore().subscribe(onChange),
          wallClock.subscribe(onChange),
        ]
        return () => offs.forEach((off) => off())
      },
    },
    EMPTY,
  ))
}

/** The account's slot in the pot each link fragment names, decoded once per fragment. */
export function potSlots(account: string | undefined): (fragment: string) => PotSlot | undefined {
  const cache = new Map<string, PotSlot | undefined>()
  return (fragment) => {
    if (!account) return undefined
    if (!cache.has(fragment)) {
      try {
        const params = decodeSplitFragment(fragment)
        const memberIndex = splitMemberIndex(params, account)
        cache.set(fragment, memberIndex < 0 ? undefined : { name: params.name, memberIndex })
      } catch {
        cache.set(fragment, undefined)
      }
    }
    return cache.get(fragment)
  }
}
