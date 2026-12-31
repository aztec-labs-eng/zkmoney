import {
  createContacts,
  memoryBackend,
  memoryStore,
  openDatabase,
  type BridgeInRecord,
  type ChainTime,
  type ContactRow,
  type Contacts,
  type EnsNames,
  type FeedItem,
  type FeedSources,
  type PaylinkRecord,
  type PaymentRequest,
  type QueryState,
  type ReadonlyStore,
  type RegistrationRef,
  type SavingsMoveTiming,
  type SipaDeposit,
  type SplitRecord,
  type TokenTransaction,
  type WithdrawalRecord,
} from "@obsidion/front-core/headless"
import entryCopy from "@obsidion/wallet-features/activity/ActivityFeedEntry/ActivityFeedEntry.copy"
import copy from "@obsidion/wallet-features/activityRow.copy"
import { DEPOSIT_PHASE_COPY } from "@obsidion/wallet-features/depositPhase"
import { contactDisplayName } from "@obsidion/wallet-features/contacts/contactsView"
import { DETECTING_AMOUNT } from "@obsidion/wallet-features/flows/activity/activityRows"
import {
  NO_INVESTING_ASSETS,
  type InvestingAssets,
} from "@obsidion/wallet-features/flows/invest/investAsset"
import type { VaultFaces } from "@obsidion/wallet-features/flows/savings/vaultFaces"
import type { ClaimSources } from "@obsidion/wallet-features/flows/notifications/notificationText"
import type { AssetUnits } from "@obsidion/wallet-features/flows/token/assetUnits"
import { fmt } from "@obsidion/wallet-features/fmt"
import { shortL1Addr } from "@obsidion/wallet-features/flows/l1Address"
import { assetFigure } from "@obsidion/wallet-features/format"
import splitCopy from "@obsidion/wallet-features/splits/SplitScreen/SplitScreen.copy"
import { encodeLinkFragment, LinkKind } from "@obsidion/sdk"
import { describe, expect, it } from "vitest"
import { activityItems, openActivity, type RowSources } from "../src/app/activity"

const ME = `0x${"1f".repeat(32)}`
const BOB = `0x${"2e".repeat(32)}`
/** The rows' own sources, for an account with no vault and no claim to name a payer by. */
const ROWS = {
  vaults: memoryStore<VaultFaces>(new Map()).readonly,
  claims: memoryStore<ClaimSources>({ methods: [], splits: [], contacts: [] }).readonly,
  chainName: () => "",
  investing: memoryStore<InvestingAssets>(NO_INVESTING_ASSETS).readonly,
}

/** The items without their rows and filing, which `the rows` and `the filing` below cover. */
const facts = (...given: Parameters<typeof activityItems>) =>
  activityItems(...given).map(
    ({ row: _row, savingsRow: _savingsRow, filed: _filed, ...item }) => item,
  )

const UNTIMED = memoryStore<QueryState<SavingsMoveTiming>>({
  status: "pending",
  refreshing: false,
}).readonly
/** No rotated wallet's previous account. */
const NO_PREVIOUS = memoryStore<string | undefined>(undefined).readonly
const ZERO = `0x${"00".repeat(32)}`
const ZERO_L1 = `0x${"00".repeat(20)}` as const
const DAI = 10n ** 18n
const url = (hash: string) => `https://explorer.test/tx-effects/${hash}`
const NO_UNITS = memoryStore<AssetUnits | undefined>(undefined).readonly

/** ENS primary names by lowercase address, each read already; the rest have none. */
const ens =
  (names: Record<string, string>): EnsNames =>
  (address) => {
    const value = names[address.toLowerCase()] ?? null
    return {
      name: "ensName",
      get: () => ({ status: "ready", value, refreshing: false }),
      subscribe: () => () => {},
      read: async () => value,
      refresh: () => {},
    } as unknown as ReturnType<EnsNames>
  }
/** The name wallet-features gives the row of a link this account sent. */
const SENT_LINK = "Sent via paylink"

const transfer = (direction: "in" | "out", tx: Partial<TokenTransaction>, over = {}): FeedItem => ({
  id: tx.txHash!,
  ts: 1_000,
  direction,
  pending: false,
  kind: "tx",
  amount: { atomic: 5n * DAI, decimals: 18 },
  tx: {
    id: tx.txHash!,
    action: direction === "out" ? "send" : "receive",
    status: "success",
    timestamp: 1_000,
    amountAtomic: 5n * DAI,
    token: {
      address: "0xd",
      name: "DAI",
      symbol: "DAI",
      decimals: 18,
      logo: "",
      amount: 5,
      price: 1,
    },
    ...tx,
  } as TokenTransaction,
  ...over,
})

const link = (canShare: boolean): FeedItem => ({
  id: "link-1",
  ts: 2_000,
  direction: "out",
  pending: false,
  kind: "link",
  link: {
    id: "link-1",
    timestamp: 2_000,
    txHash: "0xl1",
    amountAtomic: 3n * DAI,
    flavor: "direct",
    payToEmailSecret: "",
    paylink: "https://wallet.test/link#s",
    memo: "lunch",
    untilClaimable: 1_900_000_000,
  } as PaylinkRecord,
  funding: "settled",
  amount: { atomic: 3n * DAI, decimals: 18 },
  view: {
    kind: "sent",
    state: canShare ? "awaitingClaim" : "claimed",
    canShare,
    recovery: null,
    recovering: null,
    refunded: false,
  },
  paylinkStatus: canShare ? "awaitingClaim" : "claimed",
})

const request = (
  role: "outgoingLink" | "outgoingContact" | "incoming",
  detected = false,
): FeedItem => ({
  id: `req-${role}`,
  ts: 4_000,
  direction: "in",
  pending: true,
  kind: "request",
  request: { id: `req-${role}`, note: "rent", contactTag: "alice" } as PaymentRequest,
  role,
  amount: { atomic: 5n * DAI, decimals: 18 },
  detected,
})

const paidLink = (fulfillmentTxHash?: string): FeedItem => ({
  id: "req-paid",
  ts: 5_000,
  direction: "in",
  pending: false,
  kind: "paidLink",
  request: { id: "req-paid", fulfillmentTxHash } as PaymentRequest,
  amount: { atomic: 5n * DAI, decimals: 18 },
})

const deposit = (record: Partial<SipaDeposit>): FeedItem =>
  ({
    id: "dep",
    ts: 3_000,
    direction: "in",
    pending: false,
    kind: "deposit",
    record: {
      sipaAddress: "0xs",
      amountAtomic: (10n * DAI).toString(),
      tokenSymbol: "DAI",
      ...record,
    } as SipaDeposit,
    intent: "deposit",
    offer: null,
  } as FeedItem)

describe("the rows", () => {
  const rowOf = (item: FeedItem, contacts: ContactRow[] = [], sources?: Partial<RowSources>) =>
    activityItems(
      [item],
      url,
      { rows: [], contacts },
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        vaults: new Map(),
        chainName: () => "",
        ...sources,
      },
    )[0]

  it("words an open request as the web's Requests page: a link by its note and where it stands, a request to a contact by who was asked for what", () => {
    expect(rowOf(request("outgoingLink")).row).toEqual({
      title: "rent",
      lead: copy.status.unpaid,
      timed: true,
      amount: "$5.00",
      tone: "out",
      icon: "link",
    })
    expect(rowOf(request("outgoingLink", true)).row.lead).toBe(copy.status.paymentDetected)
    expect(rowOf(request("outgoingContact")).row).toMatchObject({
      title: "@alice",
      lead: "rent",
      person: "@alice",
    })
  })

  it("lists an unsettled item on the page that holds it until it settles, and a settled one on none", () => {
    const funding = { ...link(true), funding: "sent" } as FeedItem
    const claiming = transfer(
      "in",
      { txHash: "0xc", status: "pending" },
      { pending: true, link: {} },
    )
    expect(rowOf(request("outgoingLink")).listedOn).toBe("requests")
    expect(rowOf(request("outgoingContact")).listedOn).toBe("requests")
    expect(rowOf(link(true)).listedOn).toBe("paylinks")
    expect(rowOf(funding).listedOn).toBe("nowhere")
    expect(rowOf(claiming).listedOn).toBe("nowhere")
    for (const settled of [link(false), paidLink(), transfer("out", { txHash: "0xt" })])
      expect(rowOf(settled)).not.toHaveProperty("listedOn")
  })

  it("words an unclaimed link as the web's Paylinks page: by its note, unsigned", () => {
    expect(rowOf(link(true)).row).toEqual({
      title: "lunch",
      lead: "Unclaimed",
      timed: true,
      amount: "$3.00",
      tone: "out",
      icon: "link",
    })
  })

  it("quiets the figure of a link that asks for any amount", () => {
    const open = { ...request("outgoingLink"), amount: { atomic: 0n, decimals: 18 } } as FeedItem
    expect(rowOf(open).row).toMatchObject({ amount: copy.amount.any, tone: "muted" })
  })

  it("names a paid link's payer by the contact its request asked", () => {
    const paid = paidLink() as Extract<FeedItem, { kind: "paidLink" }>
    const asked = { ...paid, request: { ...paid.request, contactTag: "alice" } } as FeedItem
    expect(rowOf(asked).row.title).toBe("@alice")
    expect(rowOf(paid).row.title).toBe(entryCopy.title.someoneViaLink)
  })

  it("names a withdrawal by its wallet's saved name, over the one it was sent with, and says where it went", () => {
    const wallet = `0x${"8d".repeat(20)}`
    const alias = "Old name"
    const saved = { id: "l1", name: "Ledger", address: wallet, addressKind: "ethereum-l1" } as const
    const sent = {
      id: "wd",
      ts: 1,
      direction: "out",
      pending: false,
      kind: "withdrawal",
      record: {
        recipient: wallet,
        recipientAlias: alias,
        startTime: 1,
        phase: "done",
        amountAtomic: DAI.toString(),
        amount: DAI.toString(),
        tokenDecimals: 18,
      },
    } as unknown as FeedItem
    expect(rowOf(sent, [saved]).row).toMatchObject({ title: "Ledger", lead: shortL1Addr(wallet) })
    expect(rowOf(sent).row.title).toBe(alias)
  })

  const move = (direction: "in" | "out", over = {}) =>
    ({
      id: "move:1",
      ts: 1,
      direction,
      pending: false,
      kind: "move",
      move: {
        holdingId: "sky",
        direction: direction === "in" ? "out" : "in",
        amount: 5n * DAI,
        phase: "done",
        ...over,
      },
      state: { kind: "done" },
    } as unknown as FeedItem)
  const vaults = new Map([["sky", { name: "USDS" }]])

  it("names a Savings move by its vault, signed in neither account", () => {
    const { row, savingsRow } = rowOf(move("out"), [], { vaults })
    expect(row).toMatchObject({
      title: fmt(entryCopy.title.vault, { vault: "USDS" }),
      lead: entryCopy.move.movedFromWallet,
      tone: "out",
    })
    expect(row.amount).not.toMatch(/^[+-]/)
    expect(savingsRow?.amount).not.toMatch(/^[+-]/)
  })

  it("points a Savings move's arrow the way its money moves each account, and a switch's one way in both", () => {
    const arrows = (item: FeedItem) => {
      const { row, savingsRow } = rowOf(item, [], { vaults })
      return [row.icon, savingsRow?.icon]
    }
    expect(arrows(move("out"))).toEqual(["arrow-up-right", "arrow-down-left"])
    expect(arrows(move("in"))).toEqual(["arrow-down-left", "arrow-up-right"])
    const [main, savings] = arrows(move("out", { intoHoldingId: "aave" }))
    expect(savings).toBe(main)
  })
})

describe("the filing", () => {
  const WETH = `0x${"4e".repeat(20)}` as const
  const investing = {
    status: "ready",
    assets: [{ id: "eth", held: { underlying: WETH, l2Token: BOB } }],
  } as unknown as InvestingAssets
  const filed = (item: FeedItem, assets?: InvestingAssets) =>
    activityItems(
      [item],
      url,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      {
        vaults: new Map(),
        chainName: () => "",
        ...(assets && { investing: assets }),
      },
    )[0].filed
  const switched = {
    id: "move:1",
    ts: 1,
    direction: "out",
    pending: false,
    kind: "move",
    move: { holdingId: "sky", intoHoldingId: "aave", direction: "switch", amount: DAI },
    state: { kind: "failed" },
  } as unknown as FeedItem

  it("files each item under the web's type and status, and an unpaid request under no type", () => {
    expect(filed(transfer("out", { txHash: "0xt" }))).toEqual({ type: "sent", status: "completed" })
    expect(filed(transfer("in", { txHash: "0xf", status: "failed" }))).toEqual({
      type: "received",
      status: "failed",
    })
    expect(filed(link(true))).toMatchObject({ type: "sent" })
    expect(filed(request("outgoingLink"))).not.toHaveProperty("type")
  })

  it("files a switch under both its vaults", () => {
    expect(filed(switched)).toEqual({ type: "moves", status: "failed", vaults: ["sky", "aave"] })
  })

  it("files a deposit of an investing asset under Investments, once the assets are read", () => {
    const eth = deposit({ phase: "claimed", tokenAddress: WETH })
    expect(filed(eth, investing)).toMatchObject({ type: "deposits", invests: true })
    expect(filed(deposit({ phase: "claimed" }), investing)).not.toHaveProperty("invests")
    expect(filed(eth, { status: "pending" })).not.toHaveProperty("invests")
  })
})

describe("activityItems", () => {
  it("names a transfer as the web's row does: a saved contact by name, the zero address as the faucet", () => {
    const bob: ContactRow = {
      id: "bob",
      name: "Bobby",
      tag: "bob",
      address: BOB,
      addressKind: "aztec-l2",
    }
    const items = facts(
      [
        transfer(
          "out",
          { txHash: "0xa1", to: BOB, recipientL2Address: BOB, memo: "rent" },
          { contact: bob },
        ),
        transfer("in", { txHash: "0xa2", from: BOB, senderL2Address: BOB, to: "ada" }),
        transfer("in", { txHash: "0xa3", from: ZERO, senderL2Address: ZERO, to: ME }),
        { id: "reg", ts: 0, direction: "in", pending: true, kind: "registration" },
      ],
      url,
    )
    expect(items).toEqual([
      {
        id: "0xa1",
        ts: 1_000,
        direction: "out",
        pending: false,
        title: contactDisplayName(bob),
        amount: "-$5.00",
        tx: { hash: "0xa1", url: url("0xa1") },
        note: "rent",
        state: "success",
        kind: "transfer",
        counterparty: { tag: "bob", address: BOB },
      },
      expect.objectContaining({ id: "0xa2", amount: "+$5.00", counterparty: { address: BOB } }),
      expect.objectContaining({ id: "0xa3", title: copy.counterparty.faucet, counterparty: {} }),
    ])
  })

  it("says why a transfer failed", () => {
    const [failed] = activityItems(
      [transfer("out", { txHash: "0xf1", to: BOB, status: "failed" })],
      url,
    )
    expect(failed).toMatchObject({ label: copy.status.failed })
    expect(failed).toHaveProperty("error", expect.any(String))
  })

  it("says a failed send's money never left, and that zk.money closed before one went out", () => {
    const [dropped, closed, received, sent, claimed] = activityItems(
      [
        transfer("out", { txHash: "0xf1", to: BOB, status: "failed" }),
        transfer("out", {
          txHash: "0xf2",
          to: BOB,
          status: "failed",
          failure: { code: "tx.interrupted" },
        }),
        transfer("in", { txHash: "0xf3", from: BOB, status: "failed" }),
        transfer("out", { txHash: "0xf4", to: BOB }),
        transfer("out", { txHash: "0xf5", status: "failed" }, { link: { kind: "sent" } }),
      ],
      url,
    )
    expect(dropped).toMatchObject({ unsent: "failed" })
    expect(closed).toMatchObject({ unsent: "closed" })
    expect(received).not.toHaveProperty("unsent")
    expect(sent).not.toHaveProperty("unsent")
    expect(claimed).toMatchObject({ kind: "paylink", created: false, state: "failed" })
    expect(claimed).not.toHaveProperty("unsent")
  })

  it("says a made paylink's money never left once its funding failed, and names its Operation", () => {
    const failedLink = (op?: object): FeedItem =>
      ({ ...link(false), funding: "unsent", ...(op && { op }) } as FeedItem)
    const [failed, closed, made] = activityItems(
      [failedLink(), failedLink({ cause: "interrupted", operationId: "op-2" }), link(true)],
      url,
    )
    expect(failed).toMatchObject({ kind: "paylink", state: "failed", unsent: "failed" })
    expect(closed).toMatchObject({ unsent: "closed", operationId: "op-2" })
    expect(made).not.toHaveProperty("unsent")
  })

  it("gives a created link's address only while whoever holds it can claim it", () => {
    const [open, claimed] = facts([link(true), link(false)], url)
    expect(open).toEqual({
      id: "link-1",
      ts: 2_000,
      direction: "out",
      pending: false,
      title: SENT_LINK,
      amount: "-$3.00",
      label: "Unclaimed",
      tx: { hash: "0xl1", url: url("0xl1") },
      note: "lunch",
      kind: "paylink",
      state: "success",
      created: true,
      url: "https://wallet.test/link#s",
      claimableUntil: 1_900_000_000,
      listedOn: "paylinks",
    })
    expect(claimed).not.toHaveProperty("url")
    expect(claimed).toMatchObject({ label: "Claimed" })
  })

  it("offers a made link's cancel only while the feed offers one, and no reclaim", () => {
    const offered = (creatorAction?: "cancel" | "reclaim") =>
      activityItems([{ ...link(true), creatorAction } as FeedItem], url)[0]
    expect(offered("cancel")).toMatchObject({ cancellable: true })
    expect(offered("reclaim")).not.toHaveProperty("cancellable")
    expect(offered()).not.toHaveProperty("cancellable")
  })

  it("credits only a net headed for the balance, and shows any other deposit's gross unsigned", () => {
    const net = { netAmount: (9n * DAI).toString(), fee: DAI.toString() }
    const [swept, refunded, eth, unread] = facts(
      [
        deposit({ phase: "claimed", ...net }),
        deposit({ phase: "recovered", ...net }),
        deposit({ phase: "funded", amountAtomic: (DAI / 100n).toString(), tokenAddress: ZERO_L1 }),
        deposit({ phase: "resolved", amountAtomic: "0" }),
      ],
      url,
    )
    expect(swept).toEqual({
      id: "dep",
      ts: 3_000,
      direction: "in",
      pending: false,
      title: copy.counterparty.deposit,
      amount: "+$9",
      kind: "deposit",
    })
    expect(refunded).toMatchObject({ label: DEPOSIT_PHASE_COPY.recovered.pill })
    expect(refunded.amount).not.toMatch(/^\+/)
    expect(eth.amount).toMatch(/ETH$/)
    expect(unread.amount).toBe(DETECTING_AMOUNT)
  })

  it("shows a deposit on its way In progress at its gross until its fee is stored, then Arriving at its net", () => {
    const sweeping = (record: Partial<SipaDeposit> = {}): FeedItem => ({
      ...deposit({ phase: "sweeping", tokenAddress: `0x${"da".repeat(20)}`, ...record }),
      pending: true,
    })
    const [unread, priced] = activityItems([sweeping(), sweeping({ fee: DAI.toString() })], url)
    expect(unread).toMatchObject({ label: copy.status.inProgress, amount: "$10" })
    expect(priced).toMatchObject({ label: copy.status.arriving, amount: "+$9" })
  })

  it("names the wallet that funded a deposit, but none for an address nobody funded", () => {
    const l1Wallet = `0x${"4d".repeat(20)}`
    const [funded, unfunded] = activityItems(
      [
        deposit({ phase: "funded", walletAddress: l1Wallet }),
        deposit({ phase: "resolved", walletAddress: l1Wallet }),
      ],
      url,
    )
    expect(funded).toMatchObject({ kind: "deposit", from: l1Wallet })
    expect(unfunded).not.toHaveProperty("from")
  })

  describe("where the page reads bridge fills", () => {
    const RELAYER = `0x${"5e".repeat(20)}` as const
    const SENDER = `0x${"6a".repeat(20)}` as const
    const DEPOSITOR = `0x${"7b".repeat(20)}` as const
    const named = (item: FeedItem) =>
      activityItems([item], url, undefined, undefined, undefined, undefined, {
        readsFills: true,
        names: {},
      })[0]

    it("names no wallet while the deposit's funding is unread: a bridge's relayer may have sent it", () => {
      expect(named(deposit({ phase: "funded", walletAddress: RELAYER }))).not.toHaveProperty("from")
      const landed = named(deposit({ phase: "claimed", walletAddress: RELAYER }))
      expect(landed).not.toHaveProperty("from")
      expect(landed.row.lead).toBe("")
    })

    it("names the sender of a plain transfer", () => {
      const plain = deposit({ phase: "claimed", funding: "plain", fundingFromAddress: SENDER })
      expect(named(plain)).toMatchObject({
        kind: "deposit",
        from: SENDER,
        row: { lead: shortL1Addr(SENDER) },
      })
    })

    it("names a bridged deposit's depositor, never the relayer that filled it", () => {
      const filled = { phase: "claimed", funding: "bridge", fundingFromAddress: RELAYER } as const
      const bridgeIn = { depositor: DEPOSITOR } as BridgeInRecord
      const withBridgeIn = { ...deposit(filled), bridgeIn } as FeedItem
      expect(named(withBridgeIn)).toMatchObject({
        kind: "deposit",
        from: DEPOSITOR,
        row: { lead: shortL1Addr(DEPOSITOR) },
      })
      expect(named(deposit(filled))).not.toHaveProperty("from")
      expect(named(deposit(filled)).row.lead).toBe("")
    })

    it("names none for a direct migration deposit, which the upgrade made", () => {
      const direct = deposit({
        phase: "claimed",
        direct: { recipientCommitment: "0x01" },
        walletAddress: SENDER,
      })
      expect(named(direct)).not.toHaveProperty("from")
    })
  })

  it("sends a deposit no sweep can move to the web wallet, with the address it sits at, once it can be recovered", () => {
    const sipaAddress = `0x${"87".repeat(20)}` as const
    const web = "https://wallet.test"
    const messageSecret = "0x5ec"
    const [stuck, swept, direct, undiscovered] = activityItems(
      [
        deposit({ phase: "recoverable", sipaAddress, messageSecret }),
        deposit({ phase: "claimed", sipaAddress, messageSecret }),
        deposit({
          phase: "recoverable",
          sipaAddress,
          messageSecret,
          direct: { recipientCommitment: "0x01" },
        }),
        deposit({ phase: "recoverable", sipaAddress, messageSecret: "" }),
      ],
      url,
      undefined,
      undefined,
      web,
    )
    expect(stuck).toMatchObject({
      kind: "deposit",
      label: DEPOSIT_PHASE_COPY.recoverable.pill,
      recovery: { address: sipaAddress, url: web },
    })
    expect(swept).not.toHaveProperty("recovery")
    expect(direct).not.toHaveProperty("recovery")
    expect(undiscovered).toMatchObject({ recovery: { pending: true } })
  })

  it("links a deposit to the L1 transfer that funded it, where the chain has an explorer", () => {
    const fundingTxHash = "0xf00d"
    const [mainnet, local] = activityItems(
      [
        deposit({ phase: "claimed", fundingTxHash, l1ChainId: 1 }),
        deposit({ phase: "claimed", fundingTxHash, l1ChainId: 31337 }),
      ],
      url,
    )
    expect(mainnet.tx).toEqual({ hash: fundingTxHash, url: "https://etherscan.io/tx/0xf00d" })
    expect(local.tx).toBeUndefined()
  })

  it("reads a deposit's amounts in its own token's units", () => {
    const usd = 10n ** 6n
    const [swapped, ownToken] = activityItems(
      [
        deposit({
          phase: "claimed",
          netAmount: (9n * DAI).toString(),
          fee: DAI.toString(),
          rowToken: "0xdai",
          tokenDecimals: 6,
        }),
        deposit({
          phase: "claimed",
          netAmount: (9n * usd).toString(),
          fee: usd.toString(),
          tokenDecimals: 6,
        }),
      ],
      url,
    )
    expect(swapped).toMatchObject({ amount: "+$9" })
    expect(ownToken).toMatchObject({ amount: "+$9" })
  })

  it("names a deposit that registered the tag by it, with what reached the balance", () => {
    const fundingTxHash = "0xf00d"
    const paid = deposit({
      phase: "claimed",
      netAmount: (20n * DAI).toString(),
      fee: "0",
      fundingTxHash,
      l1ChainId: 1,
    }) as Extract<FeedItem, { kind: "deposit" }>
    const items = activityItems([{ ...paid, intent: "registration", tag: "ada" }], url)
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      kind: "deposit",
      title: "@ada",
      tag: "ada",
      amount: "+$20",
      tx: { hash: fundingTxHash, url: "https://etherscan.io/tx/0xf00d" },
    })
  })

  it("lists the requests the account made, links and to contacts, and none a contact sent", () => {
    const made = [
      request("outgoingLink"),
      request("outgoingContact"),
      request("incoming"),
      paidLink(),
    ]
    const listed = activityItems(made, url).map((item) =>
      item.kind === "request"
        ? [item.id, item.amount, item.pending, item.paid, item.link, item.note]
        : item.kind,
    )
    expect(listed).toEqual([
      ["req-paid", "+$5.00", false, true, true, undefined],
      ["req-outgoingLink", "+$5.00", true, false, true, "rent"],
      ["req-outgoingContact", "+$5.00", true, false, false, "rent"],
    ])
  })

  it("leads a request sent to a contact to them, by their saved tag and address, and a link to nobody", () => {
    const alice: ContactRow = {
      id: "alice",
      name: "Alice",
      tag: "Alice",
      address: BOB,
      addressKind: "aztec-l2",
    }
    const [unsaved, saved, link] = [
      request("outgoingContact"),
      { ...request("outgoingContact"), contact: alice },
      request("outgoingLink"),
    ].map((item) => activityItems([item], url)[0])
    expect(unsaved).toMatchObject({ kind: "request", counterparty: { tag: "alice" } })
    expect(saved).toMatchObject({ kind: "request", counterparty: { tag: "Alice", address: BOB } })
    expect(link).not.toHaveProperty("counterparty")
  })

  it("marks a request link whose payment the page has seen", () => {
    const [seen, unseen] = [request("outgoingLink", true), request("outgoingLink")].map(
      (item) => activityItems([item], url)[0],
    )
    expect(seen).toMatchObject({ kind: "request", detected: true })
    expect(unseen).not.toHaveProperty("detected")
  })

  it("lists a link paid by a receive it holds as that transfer, with its payer and hash", () => {
    // Alice is saved by her address, and her transfer carries no name.
    const receive = transfer("in", { txHash: "0xpaid", from: BOB, senderL2Address: BOB })
    if (receive.kind !== "tx") throw new Error("not a transfer")
    const alice: ContactRow = {
      id: "alice",
      name: "Alice",
      tag: "alice",
      address: BOB,
      addressKind: "aztec-l2",
    }
    const [paid] = activityItems([paidLink("0xPAID")], url, {
      rows: [receive.tx],
      contacts: [alice],
    })
    expect(paid).toMatchObject({
      // The request's id, so a sheet open on it while unpaid follows it.
      id: "req-paid",
      kind: "transfer",
      title: contactDisplayName(alice),
      counterparty: { tag: "alice", address: BOB },
      tx: { hash: "0xpaid" },
    })
  })
})

describe("a withdrawal", () => {
  const L1_WALLET = `0x${"3c".repeat(20)}`
  const withdrawal = (recipientAlias?: string, over: object = {}) =>
    ({
      id: "w-1",
      ts: 3_000,
      direction: "out",
      pending: false,
      kind: "withdrawal",
      record: {
        localId: "w-1",
        recipient: L1_WALLET,
        amount: "20",
        phase: "done",
        l2TxHash: "0xburn",
        startTime: 1_000,
        minedAt: 2_000,
        endTime: 3_000,
        ...(recipientAlias && { recipientAlias }),
        ...over,
      },
    } as unknown as FeedItem)
  const saved = (name: string): ContactRow => ({
    id: `l1:manual:${L1_WALLET}`,
    name,
    address: L1_WALLET.toUpperCase().replace("0X", "0x"),
    addressKind: "ethereum-l1",
  })

  it("says a failed withdrawal's money never left, but not one whose money went to recovery", () => {
    const [failed, closed, recoverable, recovered] = activityItems(
      [
        withdrawal(undefined, {
          phase: "failed",
          failure: { code: "withdrawal.dropped" },
          operationId: "op-w",
        }),
        withdrawal(undefined, { phase: "failed", failure: { code: "withdrawal.interrupted" } }),
        withdrawal(undefined, { phase: "recoverable" }),
        withdrawal(undefined, { phase: "recovered" }),
      ],
      url,
    )
    expect(failed).toMatchObject({ state: "failed", unsent: "failed", operationId: "op-w" })
    expect(closed).toMatchObject({ unsent: "closed" })
    expect(recoverable).toMatchObject({ state: "failed" })
    expect(recoverable).not.toHaveProperty("unsent")
    expect(recovered).not.toHaveProperty("unsent")
  })

  it("takes the wallet's saved name, over the name the withdrawal was sent with", () => {
    const [named] = activityItems([withdrawal("Old name")], url, {
      rows: [],
      contacts: [saved("etherfi")],
    })
    expect(named).toMatchObject({
      kind: "withdrawal",
      title: "etherfi",
      address: L1_WALLET,
      ts: 2_000,
    })
    const sentWith = "Old name"
    const [unnamed] = activityItems([withdrawal(sentWith)], url, {
      rows: [],
      contacts: [saved("External Wallet")],
    })
    expect(unnamed).toMatchObject({ title: sentWith })
  })

  it("names the network and the coin it arrives as", () => {
    const listed = (record: object) => {
      const item = withdrawal() as Extract<FeedItem, { kind: "withdrawal" }>
      return activityItems([{ ...item, record: { ...item.record, ...record } }], url, {
        rows: [],
        contacts: [],
      })[0]
    }
    const plain = listed({})
    expect(plain).toMatchObject({ coin: "DAI" })
    expect(plain).not.toHaveProperty("network")
    expect(listed({ stablecoinPayout: { output: "USDT" } })).toMatchObject({ coin: "USDT" })
    expect(
      listed({ swapOutput: "USDC", bridgeOut: { chainId: 8453, chainName: "Base" } }),
    ).toMatchObject({ coin: "USDC", network: "Base" })
  })

  it("takes the wallet's ENS name where the user saved none", () => {
    const ensName = "alice.eth"
    const sentWith = "Sent with"
    const savedName = "Savings wallet"
    const titled = (item: FeedItem, contacts: ContactRow[] = []) =>
      activityItems([item], url, { rows: [], contacts }, undefined, undefined, undefined, {
        readsFills: false,
        names: { [L1_WALLET]: ensName },
      })[0]
    const checksummed = L1_WALLET.toUpperCase().replace("0X", "0x") as `0x${string}`
    const toChecksummed = withdrawal() as Extract<FeedItem, { kind: "withdrawal" }>
    const sentTo = { ...toChecksummed, record: { ...toChecksummed.record, recipient: checksummed } }
    expect(titled(sentTo)).toMatchObject({ title: ensName, address: checksummed })
    expect(titled(withdrawal(sentWith))).toMatchObject({ title: sentWith })
    expect(titled(withdrawal(), [saved(savedName)])).toMatchObject({ title: savedName })
  })

  it("lists by when it was sent or mined, not by the release the feed sorted it by", () => {
    const between = transfer(
      "in",
      { txHash: "0xa9", from: BOB, senderL2Address: BOB },
      { ts: 2_500 },
    )
    expect(activityItems([withdrawal(), between], url).map((item) => item.id)).toEqual([
      "0xa9",
      "w-1",
    ])
  })
})

describe("openActivity", () => {
  const nowSec = 1_900_000_000
  const made = {
    id: "0xl1",
    txHash: "0xl1",
    flavor: "direct",
    timestamp: (nowSec - 60) * 1000,
    amountAtomic: 3n * DAI,
    token: { address: "0xd", name: "DAI", symbol: "DAI", decimals: 18, logo: "" },
    payToEmailSecret: "0xs",
    paylink: "https://wallet.test/link#s",
    fallbackSecret: "0xf",
    obsidionAccountAddress: ME,
    fromClaimable: 0,
    untilClaimable: nowSec + 86_400,
    refundableUntil: nowSec + 3_600,
  } as PaylinkRecord
  /** An open request `contactTag` sent the account `ago` seconds ago. */
  const asked = (id: string, contactTag: string, ago: number, over: Partial<PaymentRequest> = {}) =>
    ({
      id,
      contactTag,
      amountAtomic: (10n * DAI).toString(),
      tokenDecimals: 18,
      asset: "DAI",
      direction: "incoming",
      status: "pending",
      createdAt: (nowSec - ago) * 1000,
      kind: "contact",
      ...over,
    } as PaymentRequest)
  const sources = (
    links: PaylinkRecord[],
    operations: never[] = [],
    deposits: SipaDeposit[] = [],
    withdrawals: WithdrawalRecord[] = [],
  ): FeedSources =>
    ({
      rows: { records: [], loaded: true, failed: false },
      links: { records: links, loaded: true, failed: false },
      operations: { records: operations, loaded: true, failed: false },
      requests: [],
      deposits: { records: deposits, loaded: true, failed: false },
      withdrawals: { records: withdrawals, hydrated: true },
      bridgeIns: { records: [], hydrated: true },
      upgrades: { items: [], recipients: new Set(), loaded: true },
      moves: { records: [], loaded: true, failed: false },
      movesReplayed: true,
      oldVersionWithdrawals: [],
      processing: new Map(),
      rotations: [],
      syncing: false,
      now: nowSec * 1000,
    } as FeedSources)
  const opened = (
    links: PaylinkRecord[],
    operations: never[] = [],
    account: {
      deposits?: SipaDeposit[]
      withdrawals?: WithdrawalRecord[]
      tag?: string
      registrations?: RegistrationRef[]
      names?: Record<string, string>
      units?: AssetUnits
      previousAccount?: string
      requests?: PaymentRequest[]
      splits?: SplitRecord[]
      feed?: ReadonlyStore<FeedSources>
      seconds?: ReadonlyStore<number>
      contacts?: Contacts
    } = {},
  ) => {
    const chainClock = memoryStore<ChainTime | undefined>(undefined)
    const activity = openActivity({
      feed:
        account.feed ??
        memoryStore({
          ...sources(links, operations, account.deposits, account.withdrawals),
          ...(account.requests && { requests: account.requests }),
        } as FeedSources).readonly,
      registrations: memoryStore({ records: account.registrations ?? [] }).readonly,
      ...(account.tag && { tag: account.tag }),
      wallet: { networkId: "net" } as never,
      account: { getAddress: () => ({ toString: () => ME }) } as never,
      network: "testnet" as never,
      nodeUrl: "https://node.test",
      links: { origin: "https://wallet.test", linkHost: false, requestOrigin: () => "" },
      contacts:
        account.contacts ?? createContacts({ db: openDatabase(memoryBackend()), now: () => 1 }),
      readsFills: false,
      ensName: ens(account.names ?? {}),
      chainClock: chainClock.readonly,
      clock: memoryStore(1).readonly,
      seconds: account.seconds ?? memoryStore(1).readonly,
      now: () => 1,
      splits: memoryStore({ records: account.splits ?? [] }).readonly,
      savings: memoryStore({}).readonly,
      moveTiming: UNTIMED,
      units: memoryStore(account.units).readonly,
      ...ROWS,
      previousAccount: memoryStore(account.previousAccount).readonly,
    })
    return { activity, chainClock }
  }
  const linkItem = (activity: ReturnType<typeof openActivity>) => {
    const off = activity.list.subscribe(() => {})
    const item = activity.list.get().items.find((i) => i.id === made.id)
    off()
    return item
  }

  it("says the requests sent to the account can't be read once the contacts failed to load", () => {
    const read = (failed: boolean) => {
      const book = memoryStore({ records: [], loaded: !failed, failed }).readonly
      const contacts = { view: book } as unknown as Contacts
      return opened([], [], { contacts }).activity.list.get()
    }
    expect(read(true)).toMatchObject({ complete: true, requestsUnavailable: true })
    expect(read(true)).not.toHaveProperty("received")
    expect(read(false)).toMatchObject({ received: [] })
    expect(read(false)).not.toHaveProperty("requestsUnavailable")
  })

  it("lists the ENS name of each wallet a deposit came from, once read, by lowercase address", () => {
    const funder = `0x${"4D".repeat(20)}`
    const unnamed = `0x${"8e".repeat(20)}`
    const funded = (sipaAddress: string, walletAddress: string) =>
      ({
        sipaAddress,
        phase: "claimed",
        amountAtomic: DAI.toString(),
        startTime: 1,
        walletAddress,
      } as SipaDeposit)
    const { activity } = opened([], [], {
      deposits: [funded("0xs1", funder), funded("0xs2", unnamed)],
      names: { [funder.toLowerCase()]: "bob.eth" },
    })
    const off = activity.list.subscribe(() => {})
    expect(activity.list.get().ensNames).toEqual({ [funder.toLowerCase()]: "bob.eth" })
    off()
    expect(opened([]).activity.list.get()).not.toHaveProperty("ensNames")
  })

  it("leaves out a deposit still on its way to a rotated wallet's previous account", () => {
    const previous = `0x${"0b".repeat(32)}`
    const deposit = {
      sipaAddress: "0xs1",
      phase: "pendingClaim",
      amountAtomic: DAI.toString(),
      startTime: 1,
      recipientL2Address: previous,
    } as never
    const listed = (previousAccount?: string) => {
      const { activity } = opened([], [], {
        deposits: [deposit],
        ...(previousAccount && { previousAccount }),
      })
      const off = activity.list.subscribe(() => {})
      const items = activity.list.get().items
      off()
      return items.length
    }
    expect(listed()).toBe(1)
    expect(listed(previous)).toBe(0)
  })

  it("offers a made link's cancel only once it has read the chain's time", () => {
    const { activity, chainClock } = opened([made])
    const before = linkItem(activity)
    expect(before?.kind).toBe("paylink")
    expect(before).not.toHaveProperty("cancellable")
    chainClock.set({ seconds: nowSec, lead: undefined })
    expect(linkItem(activity)).toMatchObject({ kind: "paylink", cancellable: true })
  })

  it("withholds a made link's cancel while one runs, and offers it again once that one failed", () => {
    const refund = (state: "local" | "sent" | "failed", txHash?: string) =>
      ({
        operationId: "op-1",
        flow: "paylink-reclaim",
        state,
        startedAt: nowSec * 1000,
        ...(txHash && { txHash }),
        kind: "paylink-refund",
        payload: {
          networkId: "net",
          token: made.token,
          amountAtomic: "3000000000000000000",
          flavor: "direct",
          linkId: made.id,
        },
      } as never)
    const cancellableWith = (link: PaylinkRecord, op: never) => {
      const { activity, chainClock } = opened([link], [op])
      chainClock.set({ seconds: nowSec, lead: undefined })
      return linkItem(activity)
    }
    expect(cancellableWith(made, refund("local"))).not.toHaveProperty("cancellable")
    const sent = { ...made, refundTxHash: "0xr1", refundKind: "cancel" } as PaylinkRecord
    expect(cancellableWith(sent, refund("sent", "0xr1"))).not.toHaveProperty("cancellable")
    expect(cancellableWith(sent, refund("failed", "0xr1"))).toMatchObject({ cancellable: true })
  })

  it("lists a made link by its short link, not the full link it stores", () => {
    // A full link the SDK's codec encoded with seed 0..15.
    const full =
      "https://wallet.test/link#2QEDqAECAgAEWCAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAACwUBB1ggAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA0IBwNYIAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAHCdhAUAABAgMEBQYHCAkKCwwNDg8"
    const seed = Uint8Array.from({ length: 16 }, (_, i) => i)
    const { activity } = opened([{ ...made, paylink: full }])
    expect(linkItem(activity)).toMatchObject({
      url: `https://wallet.test/link#${encodeLinkFragment(LinkKind.Paylink, seed)}`,
    })
  })

  it("reads an investing asset's deposit in the asset's units, never as dollars", () => {
    const WETH = `0x${"c0".repeat(20)}` as const
    const netAtomic = 4999n * 10n ** 14n
    const record = {
      sipaAddress: "0x5e",
      phase: "claimed",
      amountAtomic: (5n * 10n ** 17n).toString(),
      netAmount: netAtomic.toString(),
      fee: (10n ** 14n).toString(),
      rowToken: WETH,
      startTime: (nowSec - 60) * 1000,
    } as Partial<SipaDeposit> as SipaDeposit
    const { activity } = opened([], [], { deposits: [record], units: new Map([[WETH, "ETH"]]) })
    const off = activity.list.subscribe(() => {})
    const [row] = activity.list.get().items
    off()
    expect(row.amount).toBe(`+${assetFigure(netAtomic, 18, "ETH")}`)
  })

  it("reads an investing asset's withdrawal in the asset's units, never as dollars", () => {
    const WETH = `0x${"c0".repeat(20)}` as const
    const burned = 5n * 10n ** 17n
    const record = {
      localId: "w-1",
      recipient: `0x${"3c".repeat(20)}`,
      amount: "0.5",
      rawAmount: burned.toString(),
      tokenDecimals: 18,
      phase: "done",
      l2TxHash: "0xburn",
      startTime: (nowSec - 60) * 1000,
      deployment: { l2Token: WETH },
    } as unknown as WithdrawalRecord
    const { activity } = opened([], [], { withdrawals: [record], units: new Map([[WETH, "ETH"]]) })
    const off = activity.list.subscribe(() => {})
    const [row] = activity.list.get().items
    off()
    expect(row.amount).toBe(`-${assetFigure(burned, 18, "ETH")}`)
    // Its money left Investments and lands as ETH, so the app never says Wallet, dollars or DAI.
    expect(row).toMatchObject({ coin: "ETH", invest: { symbol: "ETH", amount: "0.5" } })
  })

  it("lists a deposit that bought the account's tag as the web does, as one row of what landed", () => {
    const record = {
      sipaAddress: "0x5e",
      phase: "claimed",
      amountAtomic: (23n * DAI).toString(),
      netAmount: (20n * DAI).toString(),
      fee: "0",
      registrationFee: (3n * DAI).toString(),
      startTime: (nowSec - 60) * 1000,
    } as Partial<SipaDeposit> as SipaDeposit
    const rows = (account: Parameters<typeof opened>[2]) => {
      const { activity } = opened([], [], account)
      const off = activity.list.subscribe(() => {})
      const { items } = activity.list.get()
      off()
      return items.map(({ kind, title, amount }) => [kind, title, amount])
    }
    const split = [["deposit", "@ada", "+$20"]]
    // Signed in on a phone that never saw the registration: the deposit's intent names it.
    expect(rows({ deposits: [{ ...record, intent: "registration" }], tag: "ada" })).toEqual(split)
    // On the phone that registered, its record does.
    const registration = { sipaAddress: record.sipaAddress, tag: "ada", phase: "confirmed" }
    expect(rows({ deposits: [record], registrations: [registration as RegistrationRef] })).toEqual(
      split,
    )
    expect(rows({ deposits: [record] })).toEqual([["deposit", copy.counterparty.deposit, "+$20"]])
  })

  it("opens a deposit's recovery on the web wallet the account's links open on", () => {
    const stuck = {
      sipaAddress: `0x${"87".repeat(20)}`,
      phase: "recoverable",
      amountAtomic: (100n * DAI).toString(),
      messageSecret: "0x5ec",
      startTime: (nowSec - 60) * 1000,
    } as Partial<SipaDeposit> as SipaDeposit
    const { activity } = opened([], [], { deposits: [stuck] })
    const off = activity.list.subscribe(() => {})
    const [item] = activity.list.get().items
    off()
    expect(item).toMatchObject({
      kind: "deposit",
      recovery: { address: stuck.sipaAddress, url: "https://wallet.test" },
    })
  })

  it("lists a split's unpaid share requests as one row of what they add up to", () => {
    const share = (id: string, index: number, over: Partial<PaymentRequest> = {}) =>
      asked(id, "", 60, { direction: "outgoing", split: { index, share: 0 }, ...over })
    const dinner = { index: 2, shares: [{}, {}, {}] } as unknown as SplitRecord
    const { activity } = opened([], [], {
      requests: [
        share("s0", 2),
        share("s1", 2, { amountAtomic: (5n * DAI).toString() }),
        asked("plain", "ada", 30, { direction: "outgoing" }),
      ],
      splits: [dinner],
    })
    const off = activity.list.subscribe(() => {})
    const rows = activity.list.get().items.map((i) => [i.kind, i.id, i.amount])
    off()
    expect(rows).toEqual([
      ["request", "plain", "+$10.00"],
      ["split", "split_2", "$15.00"],
    ])
    expect(activity.list.get().items[1]).toMatchObject({ index: 2, count: 3, paidCount: 1 })
    expect(activity.list.get().items[1].row).toMatchObject({
      lead: fmt(splitCopy.paidCount, { paid: 1, count: 3 }),
      amount: "$15.00",
    })
  })

  it("dims a split while its cancel publishes, folds its row once that is sent, then drops it", () => {
    const operations = (state: string) =>
      ({ records: [{ operationId: "cancel-2", state }], loaded: true, failed: false } as never)
    const feed = memoryStore({
      ...sources([]),
      requests: [asked("s0", "", 60, { direction: "outgoing", split: { index: 2, share: 0 } })],
      operations: operations("local"),
    } as FeedSources)
    const seconds = memoryStore(1)
    const dinner = { index: 2, shares: [{}], cancelled: true, operationId: "cancel-2" }
    const { activity } = opened([], [], {
      feed: feed.readonly,
      seconds: seconds.readonly,
      splits: [dinner as unknown as SplitRecord],
    })
    const going = () => activity.list.get().items.map((i) => i.kind === "split" && i.going)
    const seen: (string | false | undefined)[][] = []
    const off = activity.list.subscribe(() => seen.push(going()))
    expect(going()).toEqual(["held"])
    feed.update((s) => ({ ...s, operations: operations("sent") }))
    expect(going()).toEqual(["now"])
    seconds.set(1000)
    expect(going()).toEqual([])
    expect(seen).toEqual([["now"], []])
    off()
  })

  it("handles a synchronous tick when subscribing to the fold clock without leaking subscriptions", () => {
    const operations = (state: string) =>
      ({ records: [{ operationId: "cancel-2", state }], loaded: true, failed: false } as never)
    const feed = memoryStore({
      ...sources([]),
      requests: [asked("s0", "", 60, { direction: "outgoing", split: { index: 2, share: 0 } })],
      operations: operations("local"),
    } as FeedSources)
    let activeSubs = 0
    let tick = 1
    let listeners = new Set<() => void>()
    const seconds = {
      get: () => tick,
      subscribe(fn: () => void) {
        activeSubs++
        listeners.add(fn)
        // Mirrors `createClock`: synchronously catches up on first subscribe.
        tick = 1000
        fn()
        return () => {
          activeSubs--
          listeners.delete(fn)
        }
      },
    }
    const dinner = { index: 2, shares: [{}], cancelled: true, operationId: "cancel-2" }
    const { activity } = opened([], [], {
      feed: feed.readonly,
      seconds,
      splits: [dinner as unknown as SplitRecord],
    })
    const off = activity.list.subscribe(() => {})
    feed.update((s) => ({ ...s, operations: operations("sent") }))
    expect(activity.list.get().items).toEqual([])
    expect(activeSubs).toBe(0)
    off()
  })

  it("finds the link a cancel names by its activity id, and no other", () => {
    const { activity } = opened([made])
    expect(activity.madeLink(made.id)).toBe(made)
    expect(activity.madeLink("0xother")).toBeUndefined()
  })

  it("lists the open requests from people outside the contact book, newest first, once it has read the book", async () => {
    const contacts = createContacts({ db: openDatabase(memoryBackend()), now: () => 1 })
    const activity = openActivity({
      feed: memoryStore({
        ...sources([]),
        requests: [
          asked("from-ada", "ada", 60),
          asked("from-bob", "bob", 120),
          asked("from-cleo", "cleo", 30),
          asked("declined-by-me", "cleo", 10, { status: "declined" }),
          asked("to-dan", "dan", 10, { direction: "outgoing" }),
        ],
      } as FeedSources).readonly,
      registrations: memoryStore({ records: [] }).readonly,
      wallet: { networkId: "net" } as never,
      account: { getAddress: () => ({ toString: () => ME }) } as never,
      network: "testnet" as never,
      nodeUrl: "https://node.test",
      links: { origin: "https://wallet.test", linkHost: false, requestOrigin: () => "" },
      contacts,
      readsFills: false,
      ensName: ens({}),
      chainClock: memoryStore<ChainTime | undefined>(undefined).readonly,
      clock: memoryStore(nowSec * 1000).readonly,
      seconds: memoryStore(nowSec * 1000).readonly,
      now: () => nowSec * 1000,
      splits: memoryStore({ records: [] }).readonly,
      savings: memoryStore({}).readonly,
      moveTiming: UNTIMED,
      units: NO_UNITS,
      ...ROWS,
      previousAccount: NO_PREVIOUS,
    })
    const off = activity.chats.subscribe(() => {})
    expect(activity.chats.get().nonContact).toEqual([])

    await contacts.addEntry({ name: "Ada", tag: "ada", address: BOB })
    await contacts.addEntry({ name: "bob", tag: "bob", address: ZERO, autoAdded: true })
    expect(activity.chats.get().nonContact).toEqual([
      { id: "from-cleo", tag: "cleo" },
      { id: "from-bob", tag: "bob" },
    ])
    off()
  })

  it("lists the open requests the contacts sent and their latest reminders, newest first, for the bell, once it has read the book and the requests' payments", async () => {
    const contacts = createContacts({ db: openDatabase(memoryBackend()), now: () => 1 })
    const reminded = (nowSec - 5) * 1000
    const feed = memoryStore({
      ...sources([]),
      requests: [
        asked("from-ada", "ada", 60, { note: "Dinner", remindedAt: reminded }),
        asked("from-ada-again", "ada", 30, { amountAtomic: ((45n * DAI) / 10n).toString() }),
        asked("from-bob", "bob", 20),
        asked("declined-by-me", "ada", 10, { status: "declined" }),
        asked("to-ada", "ada", 10, { direction: "outgoing", remindedAt: reminded }),
      ],
    } as FeedSources)
    const activity = openActivity({
      feed: feed.readonly,
      registrations: memoryStore({ records: [] }).readonly,
      wallet: { networkId: "net" } as never,
      account: { getAddress: () => ({ toString: () => ME }) } as never,
      network: "testnet" as never,
      nodeUrl: "https://node.test",
      links: { origin: "https://wallet.test", linkHost: false, requestOrigin: () => "" },
      contacts,
      readsFills: false,
      ensName: ens({}),
      chainClock: memoryStore<ChainTime | undefined>(undefined).readonly,
      clock: memoryStore(nowSec * 1000).readonly,
      seconds: memoryStore(nowSec * 1000).readonly,
      now: () => nowSec * 1000,
      splits: memoryStore({ records: [] }).readonly,
      savings: memoryStore({}).readonly,
      moveTiming: UNTIMED,
      units: NO_UNITS,
      ...ROWS,
      previousAccount: NO_PREVIOUS,
    })
    const offs = [activity.asks.subscribe(() => {}), activity.list.subscribe(() => {})]
    expect(activity.asks.get()).toEqual([])

    await contacts.addEntry({ name: "Ada", tag: "ada", address: BOB })
    await contacts.addEntry({ name: "bob", tag: "bob", address: ZERO, autoAdded: true })
    const ada = { requestId: "from-ada", tag: "ada", amount: "$10.00", note: "Dinner" }
    const listed = [
      { ...ada, id: `from-ada:reminder:${reminded}`, reminder: true, ts: reminded },
      {
        id: "from-ada-again",
        requestId: "from-ada-again",
        tag: "ada",
        amount: "$4.50",
        ts: (nowSec - 30) * 1000,
      },
      { ...ada, id: "from-ada", ts: (nowSec - 60) * 1000 },
    ]
    expect(activity.asks.get()).toEqual(listed)
    const received = [
      { id: "from-ada-again", tag: "ada", amount: "$4.50" },
      { id: "from-ada", tag: "ada", amount: "$10.00" },
    ]
    const onRequests = () =>
      activity.list.get().received?.map(({ id, tag, row }) => ({ id, tag, amount: row.amount }))
    expect(onRequests()).toEqual(received)
    // The bell keeps its marks for every open request sent to the account, a stranger's too, and
    // for its latest reminder.
    expect(activity.asked.get()).toEqual([
      "from-ada",
      `from-ada:reminder:${reminded}`,
      "from-ada-again",
      "from-bob",
    ])

    feed.set({ ...feed.get(), requestsLoaded: false })
    expect(activity.asks.get()).toEqual([])
    expect(onRequests()).toBeUndefined()
    expect(activity.asked.get()).toBeUndefined()
    feed.set({ ...feed.get(), requestsLoaded: true })
    expect(activity.asks.get()).toEqual(listed)
    for (const off of offs) off()
  })
})
