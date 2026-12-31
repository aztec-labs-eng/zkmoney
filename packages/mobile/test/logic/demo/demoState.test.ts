import assert from "node:assert/strict"
import { test } from "node:test"
import rowCopy from "../../../../wallet-features/src/activity/ActivityFeedEntry/ActivityFeedEntry.copy.ts"
import { openItems } from "../../../src/logic/activity/activity.ts"
import { recentOf, requestLine } from "../../../src/logic/contacts/contacts.ts"
import { PROTOCOL } from "../../../src/logic/engineClient/engineClient.ts"
import { copy } from "../../../src/logic/demo/demo.copy.ts"
import {
  ACCOUNT,
  atomicOf,
  demoState,
  isDemoLink,
  PEOPLE,
  titleOf,
} from "../../../src/logic/demo/demoState.ts"

const NOW = Date.UTC(2026, 10, 23, 12)
const state = demoState(NOW)
const account = state.account!
const items = account.activity!.items
const contacts = account.contacts!

test("the demo account is open and read at once, on the app's protocol, with no sign-in", () => {
  assert.equal(state.protocol, PROTOCOL)
  assert.equal(state.wallet, "ready")
  assert.equal(state.network, copy.network)
  assert.equal(state.signIn, undefined)
  assert.equal(state.busy, undefined)
  assert.deepEqual({ address: account.address, tag: account.tag }, ACCOUNT)
  assert.equal(account.tag, copy.tag)
  assert.equal(account.openedAt, NOW)
  assert.equal(account.balance?.complete, true)
  assert.equal(account.activity?.complete, true)
  assert.equal(contacts.complete, true)
  assert.deepEqual(account.savings, {
    shown: false,
    complete: true,
    balance: { atomic: "0", decimals: 18 },
    lines: [],
  })
})

test("its activity draws every state a row has, newest first, and lists no deposit", () => {
  const leads = new Set(items.map((item) => item.row.lead))
  const { sending, receiving, failed } = copy.row
  for (const lead of ["", sending, receiving, failed, "Unclaimed", "Claimed", "Expired"]) {
    assert.ok(leads.has(lead), lead)
  }
  const tones = [...new Set(items.map((item) => item.row.tone))]
  assert.deepEqual(tones.sort(), ["failed", "in", "muted", "out"])
  assert.ok(items.some((item) => item.row.title === copy.unknownSender))
  assert.ok(items.some((item) => item.kind === "paylink" && !item.created))
  assert.ok(!items.some((item) => item.kind === "deposit"))
  assert.deepEqual(
    items.map((item) => item.ts),
    items.map((item) => item.ts).toSorted((a, b) => b - a),
  )
  assert.equal(new Set(items.map((item) => item.id)).size, items.length)
})

test("a sample row says what the web's Activity says", () => {
  const { title, status, ethereum, youAsked, askedYou } = rowCopy
  const { sending, receiving, inProgress, failed } = status
  const words = { paylink: title.paylink, ethereum, youAsked, askedYou }
  assert.deepEqual(copy.row, { ...words, sending, receiving, inProgress, failed })
})

test("the sample's open requests and paylinks list on their own pages, answered and shared as a real account's", () => {
  const { activity, chats } = account
  const open = (tag: string, id: string) => requestLine(chats, tag, id)?.request
  const received = activity!.received!
  assert.deepEqual(
    received.map(({ tag, id, row }) => [row.person, open(tag, id)?.incoming]),
    received.map(({ tag }) => [titleOf(tag), true]),
  )
  assert.ok(received.length > 0)
  const sent = openItems(activity, "requests").flatMap((item) =>
    item.kind === "request" ? [item] : [],
  )
  assert.ok(sent.some(({ url }) => url && isDemoLink(url)))
  const toContact = sent.find(({ counterparty }) => counterparty?.tag)!
  assert.equal(open(toContact.counterparty!.tag!, toContact.id)?.incoming, false)
  const links = openItems(activity, "paylinks")
  assert.ok(links.length > 0 && links.every((item) => item.kind === "paylink" && item.cancellable))
})

test("no sample item carries a transaction, so no detail sheet opens an explorer", () => {
  assert.ok(items.every((item) => !("tx" in item)))
})

test("each of the five contacts has a chat, and recent lists them by their last transfer", () => {
  assert.equal(contacts.all.length, 5)
  for (const contact of contacts.all) {
    assert.ok((account.chats?.byTag[contact.tag]?.length ?? 0) > 0, contact.tag)
  }
  assert.deepEqual(contacts.recent, [
    "dmitri-vale",
    "cleo-park",
    "ada-lumen",
    "bo-marsh",
    "francesca-montgomery",
  ])
  assert.deepEqual(
    recentOf(contacts, 5).map((c) => c.tag),
    contacts.recent,
  )
})

test("the book holds a renamed contact, a long name and one the wallet filed by itself", () => {
  assert.ok(contacts.all.some((c) => c.name !== c.tag))
  assert.ok(contacts.all.some((c) => c.name.length > 24))
  assert.ok(contacts.all.some((c) => c.autoAdded))
})

test("every sample name is a made-up one, and each names its own made-up address", () => {
  const tags = [ACCOUNT.tag, ...PEOPLE.map((p) => p.tag)]
  const addresses = [ACCOUNT.address, ...PEOPLE.map((p) => p.address)]
  assert.equal(new Set(tags).size, tags.length)
  assert.equal(new Set(addresses).size, addresses.length)
  for (const address of addresses) assert.match(address, /^0xde70[0-9a-f]{60}$/)
  for (const contact of contacts.all) {
    assert.equal(contact.address, PEOPLE.find((p) => p.tag === contact.tag)?.address)
  }
})

test("an amount in decimal text is whole base units at 18 decimals", () => {
  assert.equal(atomicOf("12.50"), 12_500_000_000_000_000_000n)
  assert.equal(atomicOf("3"), 3_000_000_000_000_000_000n)
  for (const bad of ["", "1,50", "-2", "1e3", "0.0000000000000000001"]) {
    assert.equal(atomicOf(bad), undefined, bad)
  }
})
