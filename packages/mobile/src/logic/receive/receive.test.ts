import assert from "node:assert/strict"
import { test } from "node:test"
import type { ActivityItem } from "@obsidion/mobile-engine/protocol"
import type { WalletAccount } from "../engineClient/engineClient.ts"
import {
  addressParts,
  depositView,
  funded,
  onItsWay,
  paidRequest,
  requestLinkCode,
  searchTokens,
  unfunded,
} from "./receive.ts"

const transfer = { kind: "transfer", pending: false }
const arriving = { kind: "deposit", pending: true }
const landed = { kind: "deposit", pending: false }
const unpaidLink = { kind: "request", pending: true, paid: false }
const paidLink = { kind: "request", pending: false, paid: true }

const account = (atomic: string, items: object[], complete = true, balanceComplete = complete) =>
  ({
    balance: { atomic, complete: balanceComplete },
    activity: { items, complete },
  } as unknown as WalletAccount)

test("an account is unfunded while its balance is $0 and it has no activity, both read in full", () => {
  assert.equal(unfunded(account("0", [])), true)
  assert.equal(unfunded(account("1", [])), false)
  assert.equal(unfunded(account("0", [transfer])), false)
  assert.equal(unfunded(account("0", [], false)), false)
  assert.equal(unfunded(account("0", [], true, false)), false)
  assert.equal(unfunded(undefined), false)
})

test("an account stays unfunded while its first deposit is on its way, until it lands", () => {
  assert.equal(unfunded(account("0", [arriving])), true)
  assert.equal(unfunded(account("0", [arriving], true, false)), true)
  assert.equal(unfunded(account("0", [arriving], false)), false)
  assert.equal(unfunded(account("0", [arriving, transfer])), false)
  assert.equal(unfunded(account("0", [landed])), false)
})

test("an account is funded once it holds money or has moved some", () => {
  assert.equal(funded(account("1", [], false)), true)
  assert.equal(funded(account("0", [transfer], false)), true)
  assert.equal(funded(account("0", [landed], false)), true)
  assert.equal(funded(account("0", [], false)), false)
  assert.equal(funded(undefined), false)
})

test("a deposit on its way is no money yet", () => {
  assert.equal(funded(account("0", [arriving])), false)
  assert.equal(funded(account("1", [arriving])), true)
})

test("a request no one has paid is no money: the account stays unfunded and isn't funded", () => {
  assert.equal(unfunded(account("0", [unpaidLink])), true)
  assert.equal(unfunded(account("0", [unpaidLink], true, false)), false)
  assert.equal(unfunded(account("0", [unpaidLink, arriving], true, false)), true)
  assert.equal(funded(account("0", [unpaidLink])), false)
  assert.equal(funded(account("0", [unpaidLink, arriving])), false)
  assert.equal(unfunded(account("0", [paidLink])), false)
  assert.equal(funded(account("0", [paidLink])), true)
})

test("follows a deposit on its way until the balance holds it, and none still waiting", () => {
  assert.equal(onItsWay(undefined), undefined)
  assert.equal(onItsWay([{ address: "0xa", stage: "waiting" }]), undefined)
  assert.equal(onItsWay([{ address: "0xa", stage: "stuck" }]), undefined)
  assert.equal(
    onItsWay([
      { address: "0xa", stage: "waiting" },
      { address: "0xb", stage: "arriving" },
    ]),
    "arriving",
  )
  assert.equal(onItsWay([{ address: "0xa", stage: "added" }]), "added")
})

test("shows the address to copy until it is copied, then waits", () => {
  assert.equal(depositView(false, undefined), "copy")
  assert.equal(depositView(true, undefined), "waiting")
  assert.equal(depositView(true, { address: "0xa", stage: "waiting" }), "waiting")
})

test("follows the deposit once funds arrive, copied or not", () => {
  assert.equal(depositView(false, { address: "0xa", stage: "arriving" }), "arriving")
  assert.equal(depositView(false, { address: "0xa", stage: "added" }), "added")
  assert.equal(depositView(true, { address: "0xa", stage: "stuck" }), "stuck")
})

test("finds tokens by symbol or name, in either case", () => {
  const tokens = [
    { symbol: "USDC", name: "USD Coin" },
    { symbol: "DAI", name: "Dai" },
  ]
  assert.deepEqual(searchTokens(tokens, ""), tokens)
  assert.deepEqual(searchTokens(tokens, " coin"), [tokens[0]])
  assert.deepEqual(searchTokens(tokens, "dai"), [tokens[1]])
  assert.deepEqual(searchTokens(tokens, "eth"), [])
})

test("picks out an address's first 7 and last 5 characters", () => {
  assert.deepEqual(addressParts("0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045"), {
    head: "0xd8dA6",
    middle: "BF26964aF9D7eEd9e03E53415D37aA",
    tail: "96045",
  })
  assert.deepEqual(addressParts("0x1234"), { head: "0x1234", middle: "", tail: "" })
})

test("a request link is paid once its paying transfer succeeds, or its request is paid", () => {
  const base = { ts: 0, direction: "in", pending: false, title: "", amount: "+$25.00" } as const
  const open: ActivityItem = { ...base, id: "r1", kind: "request", paid: false, link: true }
  const paid: ActivityItem = { ...open, paid: true }
  const transfer: ActivityItem = {
    ...base,
    id: "r1",
    kind: "transfer",
    state: "success",
    counterparty: {},
  }
  assert.equal(paidRequest([open], "r1"), undefined)
  assert.equal(paidRequest([paid], "r1"), paid)
  assert.equal(paidRequest([transfer], "r1"), transfer)
  assert.equal(paidRequest([transfer], "r2"), undefined)
  assert.equal(paidRequest([transfer], undefined), undefined)
  assert.equal(paidRequest([{ ...transfer, state: "pending" }], "r1"), undefined)
  assert.equal(paidRequest([{ ...transfer, state: "failed" }], "r1"), undefined)
})

test("Receive's code holds the full link until the page publishes its short one", () => {
  const made = { id: "r1", url: "https://wallet.test/pay/ada#full" }
  const short = "https://wallet.test/request#short"
  const share = { id: "r1", url: short, qrUrl: made.url, status: "publishing" } as const
  assert.deepEqual(requestLinkCode(undefined, share), {
    url: undefined,
    qrUrl: undefined,
    status: "idle",
  })
  assert.deepEqual(requestLinkCode(made, undefined), {
    url: made.url,
    qrUrl: made.url,
    status: "idle",
  })
  // The page already follows a newer link than the one Receive shows.
  assert.deepEqual(requestLinkCode(made, { ...share, id: "r2" }), {
    url: made.url,
    qrUrl: made.url,
    status: "idle",
  })
  assert.deepEqual(requestLinkCode(made, share), {
    url: short,
    qrUrl: made.url,
    status: "publishing",
  })
  assert.deepEqual(requestLinkCode(made, { ...share, qrUrl: short, status: "ready" }), {
    url: short,
    qrUrl: short,
    status: "ready",
  })
})

test("after a failed publish, a hand-out gives the fresh short link, not the one copied before", () => {
  const made = { id: "r1", url: "https://wallet.test/pay/ada#full" }
  const copied = "https://wallet.test/request#first"
  const fresh = "https://wallet.test/request#fresh"
  const failed = { id: "r1", url: fresh, qrUrl: made.url, status: "failed" } as const
  assert.deepEqual(requestLinkCode(made, failed), {
    url: fresh,
    qrUrl: made.url,
    status: "failed",
  })
  // The next hand-out publishes the fresh link, which Copy link never copied.
  assert.notEqual(requestLinkCode(made, { ...failed, status: "publishing" }).url, copied)
})
