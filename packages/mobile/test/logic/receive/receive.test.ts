import assert from "node:assert/strict"
import { test } from "node:test"
import type {
  ActivityItem,
  DepositToken,
  EngineInvestLine,
  RequestLinkShare,
} from "@obsidion/mobile-engine/protocol"
import type { WalletAccount } from "../../../src/logic/engineClient/engineClient.ts"
import {
  addressParts,
  depositRows,
  depositView,
  funded,
  linkCopied,
  noMoneyYet,
  onItsWay,
  paidRequest,
  requestLinkCode,
  searchTokens,
  signedUpAccount,
  testNetworkName,
  unfunded,
} from "../../../src/logic/receive/receive.ts"

const transfer = { kind: "transfer", pending: false }
const arriving = { kind: "deposit", pending: true }
const landed = { kind: "deposit", pending: false }
const unpaidLink = { kind: "request", pending: true, paid: false }
const paidLink = { kind: "request", pending: false, paid: true }
const split = { kind: "split", pending: true, index: 0 }

/** An account whose @tag waits for its first deposit. */
const account = (atomic: string, items: object[], complete = true, balanceComplete = complete) =>
  ({
    registering: true,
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

test("an account with all its money in Savings or Invest is funded, whatever its activity lists", () => {
  const held = { atomic: "5", decimals: 18 }
  for (const items of [[], [arriving]]) {
    for (const holding of [{ savings: { balance: held } }, { invest: { total: held } }]) {
      const moved = { ...account("0", items), ...holding } as WalletAccount
      assert.equal(funded(moved), true)
      assert.equal(noMoneyYet(moved, false), false)
      assert.equal(noMoneyYet(moved, true), false)
    }
  }
})

test("a registered @tag had its first deposit, so an empty account that has one isn't new", () => {
  const registered = account("0", [])
  delete registered.registering
  assert.equal(unfunded(registered), false)
  assert.equal(unfunded({ ...registered, unregistered: true }), true)
  // The first deposit registers the @tag before the balance holds it: the card follows it still.
  assert.equal(unfunded({ ...registered, activity: account("0", [arriving]).activity! }), true)
})

test("an account is funded once it holds money or has moved some", () => {
  assert.equal(funded(account("1", [], false)), true)
  assert.equal(funded(account("0", [transfer], false)), true)
  assert.equal(funded(account("0", [landed], false)), true)
  assert.equal(funded(account("0", [], false)), false)
  assert.equal(funded(undefined), false)
})

test("the account a sign-up opened has no money yet while its reads run, until one shows some", () => {
  // As the page posts it: before its first balance, then a $0 read in full beside an activity
  // still reading.
  assert.equal(noMoneyYet({ address: "0xa" } as WalletAccount, true), true)
  assert.equal(noMoneyYet(account("0", [], false, true), true), true)
  assert.equal(noMoneyYet(account("0", [], false), true), true)
  assert.equal(noMoneyYet(account("0", [arriving], false), true), true)
  assert.equal(noMoneyYet(account("1", [], false), true), false)
  assert.equal(noMoneyYet(account("0", [transfer], false), true), false)
  assert.equal(noMoneyYet(undefined, true), false)
})

test("a sign-up's account is held from its first post while the sign-up runs, until money or none", () => {
  const opened = { address: "0xa" } as WalletAccount
  assert.equal(signedUpAccount(undefined, opened, true), "0xa")
  assert.equal(
    signedUpAccount(undefined, { ...account("1", [], false), address: "0xa" }, true),
    undefined,
  )
  assert.equal(signedUpAccount("0xa", { ...account("0", [], false), address: "0xa" }, false), "0xa")
  assert.equal(
    signedUpAccount("0xa", { ...account("1", [], false), address: "0xa" }, false),
    undefined,
  )
  assert.equal(signedUpAccount("0xa", undefined, false), undefined)
  assert.equal(signedUpAccount("0xa", { address: "0xb" } as WalletAccount, false), undefined)
})

test("a sign-in or a reopen holds no sign-up's account", () => {
  assert.equal(signedUpAccount(undefined, { address: "0xa" } as WalletAccount, false), undefined)
})

test("another account has no money yet only once its reads prove it", () => {
  assert.equal(noMoneyYet(account("0", [], false), false), false)
  assert.equal(noMoneyYet(account("0", []), false), true)
  assert.equal(noMoneyYet(account("0", [arriving]), false), true)
  assert.equal(noMoneyYet(account("0", [transfer]), false), false)
})

test("an account whose past deposits are still read back may have had money", () => {
  const reading = (items: object[]) => {
    const read = account("0", items)
    return { ...read, balance: { ...read.balance!, complete: false, rebuilding: true as const } }
  }
  assert.equal(noMoneyYet(reading([]), false), false)
  // A past deposit reads as on its way until the balance holds it again.
  assert.equal(noMoneyYet(reading([arriving]), false), false)
  assert.equal(noMoneyYet(reading([]), true), true)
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

test("a split no one has paid brings no funds either, as its share requests aren't", () => {
  assert.equal(unfunded(account("0", [split])), true)
  assert.equal(funded(account("0", [split])), false)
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

test("lists Add money's tokens, then the coins investing assets take, a typed symbol's first", () => {
  const usdt = { address: "0xda", symbol: "USDT", name: "Tether USD" } as DepositToken
  const dai = { address: "0x6b", symbol: "DAI", name: "Dai" } as DepositToken
  const eth: EngineInvestLine = {
    id: "eth",
    symbol: "ETH",
    decimals: 18,
    coin: { symbol: "ETH", name: "Ether" },
  }
  const delisted = { ...eth, id: "delisted", coin: undefined }
  const keys = (query: string) => depositRows([usdt, dai], [eth, delisted], query).map((r) => r.key)
  assert.deepEqual(keys(""), ["0xda", "0x6b", "eth"])
  // Tether holds "eth" too.
  assert.deepEqual(keys("eth"), ["eth", "0xda"])
  assert.deepEqual(keys("ether"), ["eth", "0xda"])
  assert.deepEqual(keys("dai"), ["0x6b"])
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

test("Add money names the test network on a test build, and Ethereum's on mainnet and in the demo", () => {
  assert.equal(testNetworkName("testnet"), "Sepolia")
  assert.equal(testNetworkName("sandbox"), "Local test network")
  assert.equal(testNetworkName("mainnet"), undefined)
  assert.equal(testNetworkName("Demo"), undefined)
  assert.equal(testNetworkName(undefined), undefined)
  assert.equal(testNetworkName("constructor"), undefined)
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
  // A failed publish's share already holds the fresh short link that the next hand-out publishes.
  const fresh = "https://wallet.test/request#fresh"
  assert.deepEqual(requestLinkCode(made, { ...share, url: fresh, status: "failed" }), {
    url: fresh,
    qrUrl: made.url,
    status: "failed",
  })
  assert.deepEqual(requestLinkCode(made, { ...share, qrUrl: short, status: "ready" }), {
    url: short,
    qrUrl: short,
    status: "ready",
  })
})

test("Copy link reads as copied only while a hand-out of the shown link still gives what it copied", () => {
  const made = { id: "r1", url: "https://wallet.test/pay/ada#full" }
  const first = "https://wallet.test/request#first"
  const fresh = "https://wallet.test/request#fresh"
  const share = (url: string, status: RequestLinkShare["status"], id = "r1"): RequestLinkShare => ({
    id,
    url,
    qrUrl: status === "ready" ? url : made.url,
    status,
  })
  const cases = [
    {
      name: "nothing copied",
      current: made,
      share: share(first, "idle"),
      copied: undefined,
      is: false,
    },
    {
      name: "the short link, publishing",
      current: made,
      share: share(first, "publishing"),
      copied: first,
      is: true,
    },
    {
      name: "the short link, published",
      current: made,
      share: share(first, "ready"),
      copied: first,
      is: true,
    },
    {
      name: "the full link, with no short one",
      current: made,
      share: undefined,
      copied: made.url,
      is: true,
    },
    {
      name: "the short link, after its publish failed",
      current: made,
      share: share(fresh, "failed"),
      copied: first,
      is: false,
    },
    {
      name: "the failed link, while a retry publishes",
      current: made,
      share: share(fresh, "publishing"),
      copied: first,
      is: false,
    },
    {
      name: "the fresh link, after the retry",
      current: made,
      share: share(fresh, "publishing"),
      copied: fresh,
      is: true,
    },
    {
      name: "a link for an amount since changed",
      current: undefined,
      share: share(first, "publishing"),
      copied: first,
      is: false,
    },
    {
      name: "a link the page replaced",
      current: made,
      share: share(first, "publishing", "r2"),
      copied: first,
      is: false,
    },
  ]
  for (const c of cases) assert.equal(linkCopied(c.current, c.share, c.copied), c.is, c.name)
})
