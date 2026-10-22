import { useCallback, useEffect, useMemo, useState } from "react"
import { useCachedRecords, type PotMoneyRecord } from "@obsidion/front-core"
import { ledgerStore } from "../../features/group/groupActions"
import { listGroups } from "../../features/group/groupStore"
import { listLinkRecords } from "../../features/paylink/linkRecords"
import { knownPotContexts } from "../../features/paylink/potRoster"
import {
  decodeSplitFragment,
  potActivityStore,
  splitMemberIndex,
} from "../../features/paylink/splitLink"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"
import type { ActivityLinks, PotRef } from "./activityView"

/** This member's slot in a pot. */
export interface PotSlot {
  name?: string
  memberIndex: number
}

type Settled = NonNullable<ActivityLinks["settled"]>

/** A pot this browser started, from its link record. */
export interface StartedPot {
  fragment: string
  name?: string
  at: number
}

/**
 * What the feed needs to name pot and group money: the pots this browser holds and started, what this
 * device's pot runs paid out as, the groups a transfer settled, and the pot money no transaction row
 * records. The pots are read again whenever `refreshOn` changes.
 */
export function usePotLinks(account: string | undefined, refreshOn: unknown) {
  const store = useMemo(potActivityStore, [])
  const { records, hydrated } = useCachedRecords(store)
  const [pots, setPots] = useState<PotRef[]>([])
  const [settled, setSettled] = useState<Settled>(() => new Map())
  const [started, setStarted] = useState<StartedPot[]>([])

  useEffect(() => {
    let cancelled = false
    setStarted(
      listLinkRecords(accountLocalStorage)
        .filter((r) => r.flavor === "split" && r.role === "created")
        .map((r) => ({
          fragment: r.fragment,
          ...(r.name ? { name: r.name } : {}),
          at: r.createdAt,
        })),
    )
    void knownPotContexts(accountLocalStorage)
      .then((contexts) => {
        if (cancelled) return
        setPots(
          contexts.flatMap((pot) => {
            try {
              const params = decodeSplitFragment(pot.fragment)
              return [
                {
                  potAddress: pot.potAddress,
                  fragment: pot.fragment,
                  name: pot.name ?? params.name,
                  secret: params.secret.toString(),
                },
              ]
            } catch {
              return []
            }
          }),
        )
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [refreshOn])

  useEffect(() => {
    const ledger = ledgerStore()
    let cancelled = false
    const load = async () => {
      const next: Settled = new Map()
      for (const group of listGroups(accountLocalStorage)) {
        const view = await ledger.list(group.groupId).catch(() => null)
        for (const edge of view?.settled ?? [])
          next.set(edge.txHash.toLowerCase(), {
            groupId: group.groupId,
            name: group.name ?? "group",
          })
      }
      if (!cancelled) setSettled(next)
    }
    void load()
    const unsubscribe = ledger.subscribe(() => void load())
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [])

  const slotOf = useMemo(() => {
    const cache = new Map<string, PotSlot | undefined>()
    return (fragment: string | undefined): PotSlot | undefined => {
      if (!fragment || !account) return undefined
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
  }, [account])

  // A donation's send went to its one-time relay, so the relay stands in for the pot it paid.
  const donated = useMemo<PotRef[]>(
    () =>
      records.flatMap((r) =>
        r.kind === "donation" && r.fragment
          ? [
              {
                potAddress: r.relay,
                fragment: r.fragment,
                name: r.potName,
                secret: "",
                donation: true,
              },
            ]
          : [],
      ),
    [records],
  )
  const links = useMemo<ActivityLinks>(
    () => ({
      pots: [...pots, ...donated],
      settled,
      potRunReason: (txHash) => store.reasonFor(txHash),
    }),
    // A new run record changes what a payout says.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [pots, donated, settled, store, records],
  )
  const money = useMemo(
    () => records.filter((r): r is PotMoneyRecord => r.kind === "ethAdd" || r.kind === "payout"),
    [records],
  )
  const fragmentOf = useCallback(
    (potAddress: string) =>
      pots.find((p) => p.potAddress.toLowerCase() === potAddress.toLowerCase())?.fragment,
    [pots],
  )
  return { links, records: money, started, slotOf, fragmentOf, hydrated }
}
