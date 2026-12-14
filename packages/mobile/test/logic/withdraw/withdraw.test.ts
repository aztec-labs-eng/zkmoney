import assert from "node:assert/strict"
import { test } from "node:test"
import {
  isEthAddress,
  shortAddress,
  withdrawCoin,
  withdrawSpeed,
  l1WalletChat,
  l1WalletNamed,
  l1WalletNameAsWord,
  l1WalletSpelled,
  l1WalletsNamed,
  l1WalletsOffered,
  l1WalletToSave,
} from "../../../src/logic/withdraw/withdraw.ts"
import type {
  ActivityItem,
  EngineContacts,
  WithdrawSpeedOffer,
} from "@obsidion/mobile-engine/protocol"

const ADDRESS = "0x7a3F9c21e84B0d5f6A12c3E9b74D08fA6e21C000"

test("takes 0x and 40 hex digits only", () => {
  assert.equal(isEthAddress(ADDRESS), true)
  assert.equal(isEthAddress(ADDRESS.slice(0, -1)), false)
  assert.equal(isEthAddress(` ${ADDRESS}`), false)
  assert.equal(isEthAddress(`${ADDRESS.slice(0, -1)}g`), false)
})

test("arrives as the coin picked while the address takes it, else the page's first", () => {
  const cases: [string, Parameters<typeof withdrawCoin>, string | undefined][] = [
    ["before the page answers", [undefined, "USDC"], "DAI"],
    ["with nothing picked", [["DAI", "USDC", "USDT"]], "DAI"],
    ["with USDT picked", [["DAI", "USDC", "USDT"], "USDT"], "USDT"],
    ["at an ether.fi Cash address", [["USDC", "USDT"]], "USDC"],
    [
      "with DAI picked for an address that turns out to be ether.fi's",
      [["USDC", "USDT"], "DAI"],
      "USDC",
    ],
    ["at an ether.fi Cash address where the page pays DAI alone", [[], "DAI"], undefined],
  ]
  for (const [name, args, coin] of cases) assert.equal(withdrawCoin(...args), coin, name)
})

test("resolves withdrawal speed across loading, unavailable, settled, blocked, and user choice", () => {
  const baseFee = "50000"
  const tip = "500000"
  const rich = { atomic: "10000000", decimals: 6 }
  const poor = { atomic: "550000", decimals: 6 }
  const live: WithdrawSpeedOffer = {
    loading: false,
    standardEtaSeconds: 2_400,
    faster: { proverTip: tip, etaSeconds: 180, settled: false },
  }

  // Loading before the first offer arrives leaves totalFee undefined so the form never prices Standard early.
  assert.deepEqual(withdrawSpeed(undefined, undefined, rich, baseFee), {
    loading: true,
    selected: undefined,
    settled: false,
    blocked: false,
    proverTip: 0n,
    totalFee: undefined,
    standardEtaSeconds: undefined,
  })
  assert.equal(withdrawSpeed({ loading: true, standardEtaSeconds: 2_400 }, undefined).loading, true)

  // Unavailable fast exit falls back to Standard with no tip.
  assert.deepEqual(
    withdrawSpeed({ loading: false, standardEtaSeconds: 2_400 }, "faster", rich, baseFee),
    {
      loading: false,
      selected: "standard",
      settled: false,
      blocked: false,
      proverTip: 0n,
      totalFee: baseFee,
      standardEtaSeconds: 2_400,
    },
  )

  // Settled fast exit selects Fast with zero tip.
  const settled: WithdrawSpeedOffer = {
    loading: false,
    standardEtaSeconds: 200,
    faster: { proverTip: tip, etaSeconds: 180, settled: true },
  }
  assert.deepEqual(withdrawSpeed(settled, "standard", rich, baseFee), {
    loading: false,
    selected: "faster",
    settled: true,
    blocked: false,
    proverTip: 0n,
    totalFee: baseFee,
    standardEtaSeconds: 200,
    faster: settled.faster,
  })

  // Default opens on Fast and adds proverTip to totalFee.
  assert.deepEqual(withdrawSpeed(live, undefined, rich, baseFee), {
    loading: false,
    selected: "faster",
    settled: false,
    blocked: false,
    proverTip: 500_000n,
    totalFee: "550000",
    standardEtaSeconds: 2_400,
    faster: live.faster,
  })

  // Picking Standard drops the proverTip.
  assert.deepEqual(withdrawSpeed(live, "standard", rich, baseFee), {
    loading: false,
    selected: "standard",
    settled: false,
    blocked: false,
    proverTip: 0n,
    totalFee: baseFee,
    standardEtaSeconds: 2_400,
    faster: live.faster,
  })

  // Unknown balance or baseFee does not block Fast; unknown baseFee leaves totalFee undefined.
  assert.deepEqual(withdrawSpeed(live, undefined, undefined, undefined), {
    loading: false,
    selected: "faster",
    settled: false,
    blocked: false,
    proverTip: 500_000n,
    totalFee: undefined,
    standardEtaSeconds: 2_400,
    faster: live.faster,
  })

  // When the whole balance cannot exceed baseFee + tip, Fast is blocked and Standard is selected.
  assert.deepEqual(withdrawSpeed(live, "faster", poor, baseFee), {
    loading: false,
    selected: "standard",
    settled: false,
    blocked: true,
    proverTip: 0n,
    totalFee: baseFee,
    standardEtaSeconds: 2_400,
    faster: live.faster,
  })

  // Sub-cent dust above baseFee + tip is still blocked because PaySheet accepts whole cents only:
  // $0.5580 floors to $0.55, which cannot cover a $0.5543 combined fee.
  const dustBalance = { atomic: "558000", decimals: 6 }
  const fractionalOffer: WithdrawSpeedOffer = {
    loading: false,
    standardEtaSeconds: 2_400,
    faster: { proverTip: "504300", etaSeconds: 180, settled: false },
  }
  assert.equal(withdrawSpeed(fractionalOffer, undefined, dustBalance, "50000").blocked, true)
  assert.equal(withdrawSpeed(fractionalOffer, undefined, dustBalance, "50000").selected, "standard")
})

test("keeps the first six characters and the last four", () => {
  assert.equal(shortAddress(ADDRESS), "0x7a3F…C000")
})

test("names a wallet by its saved name, else its ENS name, else by none", () => {
  const ens = { [ADDRESS.toLowerCase()]: "alice.eth" }
  const saved = { address: ADDRESS, name: "Card" }
  assert.deepEqual(l1WalletNamed([saved], ens, ADDRESS.toLowerCase()), {
    address: ADDRESS.toLowerCase(),
    name: "Card",
  })
  assert.deepEqual(l1WalletNamed([{ address: ADDRESS }], ens, ADDRESS), {
    address: ADDRESS,
    name: "alice.eth",
  })
  assert.deepEqual(l1WalletNamed(undefined, undefined, ADDRESS), { address: ADDRESS })
})

test("a wallet's page saves an unsaved wallet under its ENS name, else unnamed, and offers nothing else", () => {
  const book = (l1Wallets: EngineContacts["l1Wallets"], complete = true): EngineContacts => ({
    all: [],
    l1Wallets,
    recent: [],
    complete,
  })
  const ens = { [ADDRESS.toLowerCase()]: "alice.eth" }
  const cases: [string, Parameters<typeof l1WalletToSave>, ReturnType<typeof l1WalletToSave>][] = [
    ["with an ENS name", [book([]), ens, ADDRESS], { address: ADDRESS, name: "alice.eth" }],
    ["with none", [book([]), undefined, ADDRESS], { address: ADDRESS, name: "" }],
    [
      "once saved, in any case",
      [book([{ address: ADDRESS.toLowerCase() }]), ens, ADDRESS],
      undefined,
    ],
    ["while the book reads", [book([], false), ens, ADDRESS], undefined],
    ["before the page sends a book", [undefined, ens, ADDRESS], undefined],
    [
      "at the zero address a token mint reports",
      [book([]), undefined, `0x${"0".repeat(40)}`],
      undefined,
    ],
  ]
  for (const [name, args, saved] of cases) assert.deepEqual(l1WalletToSave(...args), saved, name)
})

test("finds a wallet by any part of its name without its punctuation, the one spelled out first", () => {
  const card = { address: "0x1", name: "ether.fi Cash" }
  const etherfi = { address: "0x2", name: "Etherfi" }
  const unnamed = { address: "0x3" }
  assert.deepEqual(l1WalletsNamed([card, etherfi, unnamed], "etherfi"), [etherfi, card])
  assert.deepEqual(l1WalletsNamed([card, unnamed], "etherfic"), [card])
  assert.deepEqual(l1WalletsNamed([card, unnamed], "rainbow"), [])
  const box = { address: "0x4", name: "Cashbox" }
  assert.deepEqual(l1WalletsNamed([card, box, etherfi], "cash"), [box, card])
  assert.deepEqual(l1WalletsNamed([card, unnamed], ".."), [])
})

test("Enter takes only a wallet whose whole name was typed, and only one", () => {
  const card = { address: "0x1", name: "ether.fi Cash" }
  const etherfi = { address: "0x2", name: "Etherfi" }
  assert.equal(l1WalletSpelled([card, etherfi], "ether.fi"), etherfi)
  assert.equal(l1WalletSpelled([card, etherfi], "ether"), undefined)
  assert.equal(
    l1WalletSpelled([etherfi, { address: "0x3", name: "ether-fi" }], "etherfi"),
    undefined,
  )
  assert.equal(l1WalletSpelled([{ address: "0x4", name: "💳" }], "..."), undefined)
})

test("a typed send or withdrawal reads a saved wallet's name with spaces as one word, and no other name", () => {
  const l1Wallets = [
    { address: "0x1", name: "Meta Test" },
    { address: "0x2", name: "ether.fi Cash" },
    { address: "0x3" },
  ]
  const cases: [string, string][] = [
    ["send 25 to Meta Test", "send 25 to metatest"],
    ["withdraw 25 to ether.fi Cash ", "withdraw 25 to etherficash"],
    ["pay 25 to meta te", "pay 25 to metate"],
    ["send 25 to meta", "send 25 to meta"],
    ["send 25 to ada smith", "send 25 to ada smith"],
    ["send 25 to @ada", "send 25 to @ada"],
  ]
  for (const [typed, read] of cases) assert.equal(l1WalletNameAsWord(typed, l1Wallets), read, typed)
  assert.equal(l1WalletSpelled(l1Wallets, "metatest"), l1Wallets[0])
})

test("a typed withdrawal offers every saved wallet or those it names; a send, only named ones with an amount", () => {
  const card = { address: "0x1", name: "ether.fi Cash" }
  const ledger = { address: "0x2", name: "Ledger" }
  const unnamed = { address: "0x3" }
  const cases: [string, Parameters<typeof l1WalletsOffered>[1], string[]][] = [
    ["withdraw", { withdrawal: true }, ["0x1", "0x2", "0x3"]],
    ["withdraw 20", { withdrawal: true, amount: "20" }, ["0x1", "0x2", "0x3"]],
    ["withdraw etherfi", { withdrawal: true, name: "etherfi" }, ["0x1"]],
    ["withdraw 20 to ledger", { withdrawal: true, amount: "20", name: "ledger" }, ["0x2"]],
    ["withdraw to rainbow", { withdrawal: true, name: "rainbow" }, []],
    ["send 20 to etherfi", { withdrawal: false, amount: "20", name: "etherfi" }, ["0x1"]],
    ["send to etherfi", { withdrawal: false, name: "etherfi" }, []],
    ["send 20", { withdrawal: false, amount: "20" }, []],
  ]
  for (const [typed, read, addresses] of cases) {
    const offered = l1WalletsOffered([card, ledger, unnamed], read)
    assert.deepEqual(
      offered.map((w) => w.address),
      addresses,
      typed,
    )
  }
})

test("a wallet's chat holds the withdrawals to it and the deposits from it, oldest first", () => {
  const l1Wallet = "0xAbC"
  const base = { pending: false, title: "", amount: "$1" }
  const items: ActivityItem[] = [
    {
      ...base,
      id: "out",
      ts: 2,
      direction: "out",
      kind: "withdrawal",
      state: "success",
      address: "0xabc",
    },
    { ...base, id: "in", ts: 1, direction: "in", kind: "deposit", from: "0xABC" },
    { ...base, id: "other", ts: 3, direction: "in", kind: "deposit", from: "0xdef" },
    { ...base, id: "unread", ts: 4, direction: "in", kind: "deposit" },
  ]
  const chat = l1WalletChat(items, l1Wallet, 10)
  assert.deepEqual(
    chat.map((line) => [line.item.id, line.side]),
    [
      ["in", "left"],
      ["out", "right"],
    ],
  )
})
