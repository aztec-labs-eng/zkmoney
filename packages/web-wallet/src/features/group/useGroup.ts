/**
 * One group as every group screen reads it: the record, its ledger, chat and pots, the invite rows
 * that say who has joined, and the arithmetic over them. The route's fragment is either a group id
 * or a roster announcement; opening an announcement is what materialises the group on a new device.
 */
import { useCallback, useEffect, useMemo, useState } from "react"
import { useLocation } from "react-router-dom"
import { tokenDecimalsForNetwork } from "@obsidion/core/constants"
import {
  groupNets,
  useContactsDirectory,
  type GroupChatView,
  type GroupLedgerView,
  type GroupPot,
  type MemberNet,
  type PaymentRequest,
} from "@obsidion/front-core"
import { getConfig } from "../../config/env"
import { accountLocalStorage } from "../../platform/storage/accountLocalStorage"
import { loadWalletIdentity } from "../identity/walletIdentity"
import { ledgerStore } from "./groupActions"
import { parseGroupManifest } from "./groupManifest"
import { loadGroup, memberLabel, normalizeTag, rememberGroup, type GroupRecord } from "./groupStore"
import { session } from "../../platform/session"
import { syncGroupsFromRequests } from "./groupSync"

export const emptyLedger = (): GroupLedgerView => ({
  expenses: [],
  voided: [],
  voids: [],
  rounds: [],
  settled: [],
  malformed: 0,
})

const emptyChat = (): GroupChatView => ({ messages: [], reactions: [], nudges: [], malformed: 0 })

export function useGroup() {
  const fragment = useLocation().hash.replace(/^#/, "")
  const decimals = tokenDecimalsForNetwork(getConfig().network)
  const { contacts } = useContactsDirectory()
  const myTag = normalizeTag(loadWalletIdentity()?.handle ?? "")

  const groupId = useMemo(() => {
    const manifest = parseGroupManifest(fragment)
    if (!manifest) return fragment
    rememberGroup(accountLocalStorage, {
      groupId: manifest.groupId,
      ...(manifest.name ? { name: manifest.name } : {}),
      members: manifest.members,
      role: "joined",
    })
    return manifest.groupId
  }, [fragment])

  const [group, setGroup] = useState<GroupRecord | null>(() =>
    loadGroup(accountLocalStorage, groupId),
  )
  const [ledger, setLedger] = useState<GroupLedgerView>(emptyLedger)
  const [chat, setChat] = useState<GroupChatView>(emptyChat)
  const [pots, setPots] = useState<GroupPot[]>([])
  /** Undefined until the first read, so nothing redirects on a list that has not loaded. */
  const [requests, setRequests] = useState<PaymentRequest[]>()

  const refresh = useCallback(() => {
    const store = ledgerStore()
    void store
      .list(groupId)
      .then(setLedger)
      .catch(() => setLedger(emptyLedger()))
    void store
      .listChat(groupId)
      .then(setChat)
      .catch(() => setChat(emptyChat()))
    void store
      .listPots(groupId)
      .then(setPots)
      .catch(() => setPots([]))
  }, [groupId])

  useEffect(() => {
    refresh()
    return ledgerStore().subscribe((id) => {
      if (id === groupId.toLowerCase()) refresh()
    })
  }, [groupId, refresh])

  // A member's signing key and their join both arrive on the invite rail, after this screen opens.
  useEffect(() => {
    const sync = () =>
      void session().requests.all().then((rows) => [...rows])
        .then((rows) => {
          syncGroupsFromRequests(accountLocalStorage, rows)
          setGroup(loadGroup(accountLocalStorage, groupId))
          setRequests(rows)
        })
        .catch(() => setRequests([]))
    sync()
    return session().requests.view.subscribe(sync)
  }, [groupId])

  const label = useCallback(
    (tag: string) => {
      const member = group?.members.find((m) => m.tag === tag)
      const contact = contacts.find((c) => c.tag?.toLowerCase() === tag)
      return contact?.name ?? memberLabel(member, tag)
    },
    [group, contacts],
  )

  // Nets sum to zero by construction. A throw means the ledger and the roster disagree, which is
  // worth saying out loud: the alternative is a plausible-looking set of wrong balances.
  let nets: MemberNet[] | undefined
  let netsError: string | undefined
  if (group) {
    try {
      nets = groupNets(
        ledger.expenses,
        group.members.map((m) => m.tag),
        ledger.settled,
      )
    } catch (e) {
      netsError = e instanceof Error ? e.message : String(e)
    }
  }

  return {
    groupId,
    group,
    ledger,
    chat,
    pots,
    requests,
    refresh,
    label,
    myTag,
    decimals,
    nets,
    netsError,
  }
}
