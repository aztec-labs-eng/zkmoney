import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { AppTaggingSecret, AppTaggingSecretKind, SiloedTag } from "@aztec-labs/stdlib/logs"
import { memoryStore, type PaymentRequest, type SplitRecord } from "@obsidion/front-core/headless"
import {
  bundledLinkLocator,
  bundledNoticeboard,
  classOnlyAddresses,
  type ContractClasses,
  DEFAULT_CONTRACTS,
} from "@obsidion/sdk"
import type { ClaimSources } from "@obsidion/wallet-features/flows/notifications/notificationText"
import { exportTransferChecks, type TransferCheckDeps } from "../src/app/transferCheck"

const SHARE: PaymentRequest = {
  id: "0xAB",
  contactTag: "",
  asset: "USDC",
  direction: "outgoing",
  kind: "link",
  status: "pending",
  createdAt: 1,
  amountAtomic: "10000000",
  tokenDecimals: 6,
  split: { index: 2, share: 0 },
}

const NO_CLAIMS: ClaimSources = { methods: [], splits: [], contacts: [] }

/** Each contract at its bundled class. */
const bundledOf = (contract: string) =>
  contract === DEFAULT_CONTRACTS.linkLocator ? bundledLinkLocator : bundledNoticeboard
const classes: ContractClasses = {
  getArtifactForClass: (id, contract) => bundledOf(contract).getArtifactForClass(id, contract),
  getKnownClassIds: (contract) => bundledOf(contract).getKnownClassIds(contract),
}

describe("exportTransferChecks", () => {
  const originalWindow = globalThis.window
  const posted: Array<{ kind: string; body?: string }> = []

  let boards: AztecAddress[]
  let locators: AztecAddress[]

  // The sdk keeps the hash of each contract's class. Hashing yields on a timer, so a fake clock stops it.
  beforeAll(async () => {
    ;[boards, locators] = await Promise.all([
      classOnlyAddresses(classes, DEFAULT_CONTRACTS.noticeboard),
      classOnlyAddresses(classes, DEFAULT_CONTRACTS.linkLocator),
    ])
  }, 30_000)

  beforeEach(() => {
    vi.useFakeTimers()
    posted.length = 0
    ;(globalThis as unknown as { window: unknown }).window = {
      webkit: {
        messageHandlers: {
          zkmEngine: {
            postMessage: async (msg: { kind: string; body?: string }) => {
              posted.push(msg)
              return null
            },
          },
        },
      },
    }
  })

  afterEach(() => {
    vi.useRealTimers()
    if (originalWindow === undefined) {
      delete (globalThis as unknown as { window?: unknown }).window
    } else {
      globalThis.window = originalWindow
    }
  })

  function makeDeps(overrides: Partial<TransferCheckDeps> = {}): {
    deps: TransferCheckDeps
    token: AztecAddress
  } {
    const token = new AztecAddress(new Fr(0x1234n))
    const recipient = new AztecAddress(new Fr(0x5678n))
    const mainPortal = "0x1111111111111111111111111111111111111111" as const
    const foreignPortal = "0x2222222222222222222222222222222222222222" as const
    const deps: TransferCheckDeps = {
      account: {
        getAddress: () => recipient,
        getEncryptionSecret: async () => new Fr(0x99n),
      } as unknown as TransferCheckDeps["account"],
      token,
      node: {
        getPrivateLogsByTags: async ({ tags }: { tags: unknown[] }) => tags.map(() => []),
      } as unknown as TransferCheckDeps["node"],
      pxe: {
        getSyncedBlockHeader: async () => ({ globalVariables: { blockNumber: 42 } }),
      } as unknown as TransferCheckDeps["pxe"],
      nodeUrl: "https://node.example",
      decimals: 6,
      contacts: async () => [],
      networkId: "0xr0llup",
      contractService: classes,
      scannedMessages: async () => undefined,
      requests: async () => [],
      claims: memoryStore(NO_CLAIMS).readonly,
      splits: true,
      tag: "me",
      addressOf: async () => null,
      l1Url: "https://l1.example",
      l1Head: async () => 1_000n,
      deployment: async () =>
        ({
          pinned: { portal: mainPortal },
          deployment: { bridges: [{ portal: mainPortal }] },
        } as unknown as Awaited<ReturnType<TransferCheckDeps["deployment"]>>),
      deposits: async () => [
        {
          sipaAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          recipientL2Address: recipient.toString(),
          messageSecret: "0x01",
          recipientHash: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          recoveryAddress: "0xcccccccccccccccccccccccccccccccccccccccc",
          l1ChainId: 1,
          amountAtomic: "0",
          tokenSymbol: "USDC",
          phase: "claimed",
          startTime: 0,
          rescanFrom: "900",
          sweeps: [
            {
              inboxIndex: "1",
              sweepTxHash: "0x10",
              netAmount: "100",
              messageKey: "0x00000000000000000000000000000000000000000000000000000000000000aa",
            },
          ],
          pendingSweeps: [
            {
              inboxIndex: "2",
              amount: "200",
              messageKey: "0x00000000000000000000000000000000000000000000000000000000000000bb",
              blockNumber: "995",
              sweepTxHash: "0x20",
              portal: mainPortal,
            },
            {
              inboxIndex: "3",
              amount: "300",
              messageKey: "0x00000000000000000000000000000000000000000000000000000000000000cc",
              blockNumber: "996",
              sweepTxHash: "0x30",
              portal: foreignPortal,
            },
            {
              inboxIndex: "4",
              amount: "400",
              messageKey: "0x00000000000000000000000000000000000000000000000000000000000000dd",
              blockNumber: "997",
              sweepTxHash: "0x40",
              portal: mainPortal,
              spent: true,
            },
          ],
        },
      ],
      withdrawals: async () => [],
      moves: async () => [],
      computeTag: async (preTag) => new SiloedTag(new Fr(BigInt(preTag.index + 1))),
      ...overrides,
    }
    return { deps, token }
  }

  it("overlaps l1FromBlock, exports knownDepositKeys, and retains last L1 inputs on failure", async () => {
    let failL1 = false
    const { deps, token } = makeDeps({
      l1Head: async () => {
        if (failL1) throw new Error("L1 RPC down")
        return 1_000n
      },
    })
    const stop = exportTransferChecks(deps)
    try {
      const secret = new AppTaggingSecret(new Fr(7n), token, AppTaggingSecretKind.UNCONSTRAINED)
      await SiloedTag.compute({ extendedSecret: secret, index: 0 })
      await vi.advanceTimersByTimeAsync(5_000)

      expect(posted).toHaveLength(1)
      const first = JSON.parse(posted[0]!.body!) as Record<string, unknown>
      expect(first.l1Url).toBe("https://l1.example")
      // Honors rescanFrom (900) when lower than head + 1 - 64 (937).
      expect(first.l1FromBlock).toBe(900)
      expect(first.pendingDeposits).toEqual([
        {
          messageKey: "0x00000000000000000000000000000000000000000000000000000000000000bb",
          amount: "200",
        },
      ])
      expect(first.knownDepositKeys).toEqual([
        "0x00000000000000000000000000000000000000000000000000000000000000aa",
        "0x00000000000000000000000000000000000000000000000000000000000000dd",
      ])

      // Transient L1 failure on the next export keeps the last good L1 inputs instead of clearing them.
      failL1 = true
      await SiloedTag.compute({ extendedSecret: secret, index: 1 })
      await vi.advanceTimersByTimeAsync(5_000)

      expect(posted).toHaveLength(2)
      const second = JSON.parse(posted[1]!.body!) as Record<string, unknown>
      expect(second.l1Url).toBe("https://l1.example")
      expect(second.l1FromBlock).toBe(900)
      expect(second.pendingDeposits).toEqual(first.pendingDeposits)
      expect(second.knownDepositKeys).toEqual(first.knownDepositKeys)
    } finally {
      stop()
    }
  })

  it("exports each zk.money contact's next message once the request scan has run", async () => {
    const ann = `0x${"0a".repeat(32)}`
    const bob = `0x${"0b".repeat(32)}`
    const saved = "Ann Lee"
    let scanned: Awaited<ReturnType<TransferCheckDeps["scannedMessages"]>>
    const { deps, token } = makeDeps({
      contacts: async () => [
        { id: "ann", address: ann, name: saved, tag: "ann", addressKind: "aztec-l2" },
        { id: "bob", address: bob, name: "bob", tag: "bob", addressKind: "aztec-l2" },
        {
          id: "eve",
          address: `0x${"0e".repeat(32)}`,
          name: "eve",
          tag: "eve",
          addressKind: "aztec-l2",
          autoAdded: true,
        },
        {
          id: "mal",
          address: `0x${"0d".repeat(32)}`,
          name: "mal",
          tag: "mal",
          addressKind: "aztec-l2",
          provenance: "qr-scan",
          verified: false,
        },
        {
          id: "ledger",
          address: `0x${"0c".repeat(20)}`,
          name: "Ledger",
          addressKind: "ethereum-l1",
        },
      ],
      scannedMessages: async () => scanned,
      requests: async () => [SHARE],
    })
    const stop = exportTransferChecks(deps)
    try {
      const secret = new AppTaggingSecret(new Fr(7n), token, AppTaggingSecretKind.UNCONSTRAINED)
      const exported = async (index: number) => {
        await SiloedTag.compute({ extendedSecret: secret, index })
        await vi.advanceTimersByTimeAsync(5_000)
        expect(posted).toHaveLength(index + 1)
        return JSON.parse(posted.at(-1)!.body!) as { requests?: unknown }
      }
      expect(await exported(0)).not.toHaveProperty("requests")

      scanned = { next: { [ann]: 3 }, first: { block: 30, tx: 0, log: 0, more: false } }
      expect((await exported(1)).requests).toMatchObject({
        boards: boards.map(String),
        networkId: "0xr0llup",
        fromBlock: 31,
        known: ["0xab"],
        contacts: [
          { address: ann, tag: "ann", name: saved, next: 3 },
          { address: bob, tag: "bob", name: "@bob", next: 0 },
        ],
      })
    } finally {
      stop()
    }
  })

  /** The requests' part of the first bundle a page with `overrides` posts. */
  async function exportedRequests(overrides: Partial<TransferCheckDeps>) {
    posted.length = 0
    const { deps, token } = makeDeps({ scannedMessages: async () => ({ next: {} }), ...overrides })
    const stop = exportTransferChecks(deps)
    try {
      const secret = new AppTaggingSecret(new Fr(7n), token, AppTaggingSecretKind.UNCONSTRAINED)
      await SiloedTag.compute({ extendedSecret: secret, index: 0 })
      await vi.advanceTimersByTimeAsync(5_000)
      return JSON.parse(posted.at(-1)!.body!).requests as Record<string, unknown[]>
    } finally {
      stop()
    }
  }

  it("exports each open request to a tag the Registry resolves, and its payer as a sender", async () => {
    const [ann, bob] = [`0x${"0a".repeat(32)}`, `0x${"0B".repeat(32)}`]
    const saved = "Ann Lee"
    const asked = (id: string, contactTag: string, over: Partial<PaymentRequest> = {}) => ({
      ...SHARE,
      kind: "contact" as const,
      split: undefined,
      id,
      contactTag,
      ...over,
    })
    const page: Partial<TransferCheckDeps> = {
      contacts: async () => [
        { id: "ann", address: ann, name: saved, tag: "Ann", addressKind: "aztec-l2" },
      ],
      scannedMessages: async () => ({ next: { [bob.toLowerCase()]: 2 } }),
      requests: async () => [
        asked("0xA1", "ann"),
        asked("0xb1", "bob"),
        asked("0xb2", "bob", { split: { index: 2, share: 1 } }),
        asked("0xc1", "nobody"),
        asked("0xd1", "unread"),
        asked("0xe1", "bob", { direction: "incoming" }),
        asked("0xf1", "bob", { status: "declined" }),
        SHARE,
      ],
      addressOf: async (tag) => {
        if (tag === "unread") throw new Error("node down")
        return { ann, bob }[tag] ?? null
      },
    }
    const requests = await exportedRequests(page)
    expect(requests.declines).toMatchObject([
      { id: "0xa1", payer: ann },
      { id: "0xb1", payer: bob.toLowerCase() },
      { id: "0xb2", payer: bob.toLowerCase() },
    ])
    // Bob is no contact, so he has no tag to ask under.
    expect(requests.contacts).toEqual([
      { address: ann, tag: "ann", name: saved, next: 0 },
      { address: bob.toLowerCase(), next: 2 },
    ])
    expect(requests.splits).toEqual({ tag: "me", locators: locators.map(String) })

    const without = await exportedRequests({ ...page, splits: false })
    expect(without.declines).toMatchObject([{ id: "0xa1" }, { id: "0xb1" }])
    expect(without).not.toHaveProperty("splits")
  })

  it("exports each open request link and split share with the words of its payer's report", async () => {
    const cash = { id: 3, kind: "other" as const, label: "Cash", details: "" }
    const dinner = { index: 2, shares: [{ payer: { name: "Cara" } }] } as unknown as SplitRecord
    const claims = memoryStore({
      methods: [cash],
      splits: [dinner],
      contacts: [],
    } as unknown as ClaimSources).readonly
    const requests = [
      SHARE,
      { ...SHARE, id: "0x01", split: undefined },
      { ...SHARE, id: "0x02", claimedPaid: { method: 3, at: 2 } },
      { ...SHARE, id: "0x03", status: "fulfilled" as const },
    ]
    const exported = async (splits: boolean) =>
      (await exportedRequests({ claims, splits, requests: async () => requests })).claims
    expect(await exported(true)).toMatchObject([
      {
        id: "0xab",
        title: expect.stringContaining("Cara"),
        description: expect.not.stringContaining("Cash"),
        byMethod: { 3: expect.stringContaining("Cash") },
      },
      { id: "0x01", byMethod: { 3: expect.stringContaining("Cash") } },
    ])
    expect(await exported(false)).toMatchObject([{ id: "0x01" }])
  })

  it("uses the 64-block overlap when no rescanFrom is set", async () => {
    const { deps, token } = makeDeps({ deposits: async () => [] })
    const stop = exportTransferChecks(deps)
    try {
      const secret = new AppTaggingSecret(new Fr(8n), token, AppTaggingSecretKind.UNCONSTRAINED)
      await SiloedTag.compute({ extendedSecret: secret, index: 0 })
      await vi.advanceTimersByTimeAsync(5_000)

      expect(posted).toHaveLength(1)
      const bundle = JSON.parse(posted[0]!.body!) as Record<string, unknown>
      expect(bundle.l1FromBlock).toBe(937)
      expect(bundle.knownDepositKeys).toEqual([])
    } finally {
      stop()
    }
  })

  it("loads persisted L1 inputs when the first read after reopening fails, then retries", async () => {
    let saved: string | undefined
    const lastL1Store = {
      get: async () => saved,
      set: async (value: string) => {
        saved = value
      },
    }

    // Session 1: succeeds and persists L1 inputs.
    const { deps: deps1, token } = makeDeps({ lastL1Store })
    const stop1 = exportTransferChecks(deps1)
    try {
      const secret = new AppTaggingSecret(new Fr(9n), token, AppTaggingSecretKind.UNCONSTRAINED)
      await SiloedTag.compute({ extendedSecret: secret, index: 0 })
      await vi.advanceTimersByTimeAsync(5_000)
      expect(posted).toHaveLength(1)
      expect(saved).toBeDefined()
    } finally {
      stop1()
    }

    // Session 2 (reopen): first L1 read fails; falls back to persisted L1 inputs, then retries.
    posted.length = 0
    let failL1 = true
    const { deps: deps2 } = makeDeps({
      lastL1Store,
      l1Head: async () => {
        if (failL1) throw new Error("L1 RPC down on reopen")
        return 1_200n
      },
      deposits: async () => [],
    })
    const stop2 = exportTransferChecks(deps2)
    try {
      const secret = new AppTaggingSecret(new Fr(9n), token, AppTaggingSecretKind.UNCONSTRAINED)
      await SiloedTag.compute({ extendedSecret: secret, index: 1 })
      await vi.advanceTimersByTimeAsync(5_000)

      expect(posted).toHaveLength(1)
      const fallback = JSON.parse(posted[0]!.body!) as Record<string, unknown>
      expect(fallback.l1Url).toBe("https://l1.example")
      expect(fallback.l1FromBlock).toBe(900)

      // L1 recovers; retry timer fires automatically without needing another PXE sync.
      failL1 = false
      await vi.advanceTimersByTimeAsync(10_000)

      expect(posted).toHaveLength(2)
      const recovered = JSON.parse(posted[1]!.body!) as Record<string, unknown>
      expect(recovered.l1Url).toBe("https://l1.example")
      expect(recovered.l1FromBlock).toBe(1_137)
    } finally {
      stop2()
    }
  })

  it("backs off L1 retries without reposting an unchanged bundle while L1 stays down", async () => {
    let l1Calls = 0
    let failL1 = true
    const { deps, token } = makeDeps({
      l1Head: async () => {
        l1Calls += 1
        if (failL1) throw new Error("L1 offline")
        return 2_000n
      },
      deposits: async () => [],
    })
    const stop = exportTransferChecks(deps)
    try {
      const secret = new AppTaggingSecret(new Fr(10n), token, AppTaggingSecretKind.UNCONSTRAINED)
      await SiloedTag.compute({ extendedSecret: secret, index: 0 })
      await vi.advanceTimersByTimeAsync(5_000)

      // First export posts L2-only bundle and schedules retry at 10s.
      expect(posted).toHaveLength(1)
      expect(l1Calls).toBe(1)

      // 10s retry fails: next delay backs off to 20s and does not repost the unchanged bundle.
      await vi.advanceTimersByTimeAsync(10_000)
      expect(l1Calls).toBe(2)
      expect(posted).toHaveLength(1)

      // Another 10s passes: still waiting on the 20s backoff.
      await vi.advanceTimersByTimeAsync(10_000)
      expect(l1Calls).toBe(2)
      expect(posted).toHaveLength(1)

      // Remaining 10s completes the 20s backoff; L1 recovers and posts the fresh bundle.
      failL1 = false
      await vi.advanceTimersByTimeAsync(10_000)
      expect(l1Calls).toBe(3)
      expect(posted).toHaveLength(2)
      const recovered = JSON.parse(posted[1]!.body!) as Record<string, unknown>
      expect(recovered.l1FromBlock).toBe(1_937)
    } finally {
      stop()
    }
  })

  it("clamps rescanFrom older than 10,000 blocks to the 10,000-block floor", async () => {
    const { deps, token } = makeDeps({
      l1Head: async () => 20_000n,
      deposits: async () => [
        {
          sipaAddress: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          recipientL2Address: new AztecAddress(new Fr(0x5678n)).toString(),
          messageSecret: "0x01",
          recipientHash: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          recoveryAddress: "0xcccccccccccccccccccccccccccccccccccccccc",
          l1ChainId: 1,
          amountAtomic: "0",
          tokenSymbol: "USDC",
          phase: "claimed",
          startTime: 0,
          rescanFrom: "100",
        },
      ],
    })
    const stop = exportTransferChecks(deps)
    try {
      const secret = new AppTaggingSecret(new Fr(11n), token, AppTaggingSecretKind.UNCONSTRAINED)
      await SiloedTag.compute({ extendedSecret: secret, index: 0 })
      await vi.advanceTimersByTimeAsync(5_000)

      expect(posted).toHaveLength(1)
      const bundle = JSON.parse(posted[0]!.body!) as Record<string, unknown>
      expect(bundle.l1FromBlock).toBe(10_001)
    } finally {
      stop()
    }
  })
})
