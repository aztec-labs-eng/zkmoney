// @vitest-environment node
import { WalletError } from "@obsidion/core/errors"
import { AztecAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Grumpkin } from "@aztec-labs/foundation/crypto/grumpkin"
import { WITHDRAWAL_FEES } from "@obsidion/core/constants"
import {
  deriveBootstrapKey,
  fixed,
  fundingLocalId,
  linkIdFor,
  loadRecords,
  memoryStore,
  persistedRotation,
  type HoldingPrice,
  type MoveAttempt,
  type PaylinkRecord,
  type Session,
} from "@obsidion/front-core"
import { predictAccountAddressLocally } from "@obsidion/l1-contracts/account.js"
import { encodeUserHandle, runBackupPasskeyCreation } from "@obsidion/passkey-web"
import {
  decodePaylinkInline,
  encodePaylinkInline,
  priceLatencyTip,
  RevertingSweepError,
} from "@obsidion/sdk"
import type { FundingAmount, ObsidionWallet, WithdrawalOptions } from "@obsidion/sdk"
import { TransactionReceiptNotFoundError } from "viem"
import type { Address, PublicClient } from "viem"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { seedDeviceKeys, closeTestSession } from "../support/page"
import { EXECUTOR } from "../support/executor"
import { fakeReads } from "../support/fakeReads"
import { holdingsOf } from "../support/holdings"
import { allowanceReads, l1Reads, relayL1, relaySponsor } from "../support/relayBatches"
import { openTestSession } from "../support/session"
import { savedIdentity, setIdentity } from "../support/identity"
import {
  OWNER as RECORD_OWNER,
  PLAN,
  SIPA,
  addr,
  signedRecord,
  storedRotation,
  testRotations,
  word,
} from "../support/backupAdd"
import {
  depositedAmount,
  signedChangeFor,
  sweepFunding,
  type BackupFlowReads,
} from "@obsidion/wallet-features/flows/backupPasskey/backupFlowDeps"
import { OXIDE_WITHDRAWER, portalDomain, releaseNode } from "../support/releaseReads"
import type { UpgradeStatus } from "@obsidion/wallet-features/migration/upgradeState"
import copy from "@obsidion/wallet-features/operations/operation.copy"
import {
  creatorLinkFor,
  recoverSponsoredLink,
} from "@obsidion/wallet-features/flows/paylink/sponsoredPaylink"
import {
  backupUserName,
  buildBackupAddDeps,
  buildBackupFlowDeps,
} from "../../src/app/backupPasskeyRuntime"
import { fmt } from "../../src/lib/fmt"

/** The rail that pays the funding burn's batch and its release request, a faster one's latency tip included. */
const SPONSOR = relaySponsor({ maxLatencyTip: 400n * 10n ** 18n })

// What the flow's dependencies read off the session and the other services, set per test.
const fakes = {
  store: {} as unknown,
  /** The unlocked session's signer and the account its wallet builds for it. */
  keys: undefined as { authProvider: unknown; account: unknown } | undefined,
  sponsor: SPONSOR,
  tokenService: {
    setTeeSigner: vi.fn(),
    sendTokenSponsored: vi.fn(async () => undefined),
    fetchTokenInformation: vi.fn(async () => ({ symbol: "OXDAI", decimals: 18 })),
    exitToL1PrivateSponsored: vi.fn(
      async (..._args: unknown[]): Promise<{ txHash: string; blockNumber?: number }> => ({
        txHash: `0x${"01".repeat(32)}`,
      }),
    ),
  },
  burnHash: `0x${"01".repeat(32)}`,
  /** What the allowance pays now: all of it while unset. */
  spendable: undefined as bigint | undefined,
  /** The least the deposit address must hold for the sweep to run. */
  sweepNeeds: 0n,
  client: {} as unknown,
  tuple: {} as unknown,
  observe: vi.fn(),
  seed: vi.fn(),
  readStrandedToken: vi.fn(),
  envFactory: `0x${"af".repeat(20)}`,
  generations: vi.fn(),
  savings: Promise.resolve(undefined) as Promise<unknown>,
  /** Savings' share price; unread while unset. */
  price: undefined as HoldingPrice | undefined,
  readSpendShape: vi.fn(),
  prepareBackupRotation: vi.fn(),
  fundingAmount: vi.fn(),
  recover: vi.fn(async (..._args: unknown[]) => "0xrefund"),
  linkRefundable: vi.fn(async (..._args: unknown[]) => "now" as const),
}

const DAI = 10n ** 18n
const L1_DAI = `0x${"d4".repeat(20)}`
const MAIN_TOKEN = `0x${"2a".repeat(32)}`
const SAVINGS_TOKEN = `0x${"5a".repeat(32)}`
const SAVINGS_PORTAL = `0x${"5b".repeat(20)}`

const ACCOUNT_FACTORY = `0x${"af".repeat(20)}`
const FEE_JAR = `0x${"6a".repeat(20)}` as Address
const RELAY_EXECUTOR = `0x${"e7".repeat(20)}` as Address
const h = { auth: { providerFor: () => ({}) } as Record<string, unknown> }
const fakeAuth = () => h.auth

/** The reads and chain calls the flow runs over, each the test's. */
const FLOW_READS: BackupFlowReads = {
  l1PublicClient: () => fakes.client as PublicClient,
  observeSipas: fakes.observe,
  getOxideToken: (async (_wallet: unknown, _contracts: unknown, token: string) => ({
    token,
  })) as never,
  readBridgeDestination: async () => fakes.tuple as never,
  fundingAmount: fakes.fundingAmount,
  // The call's data stands for the fee jar it pays, which the simulation checks.
  buildBackupSweep: async (_client, _rotation, _signature, _tuple, feeJar) => ({
    to: ACCOUNT_FACTORY as Address,
    data: feeJar,
  }),
  // Only the deployment's RelayExecutor running the sweep that pays its fee jar is simulated. That
  // sweep reverts unless the deposit address holds what the test sets.
  simulateBackupSweep: async (_client, { call, relayExecutor, funding }) => {
    if (relayExecutor !== RELAY_EXECUTOR || call.data !== FEE_JAR) {
      throw new Error("not the deployment's sweep")
    }
    if (funding < fakes.sweepNeeds) throw new RevertingSweepError("short", new Error("revert"))
  },
  prepareBackupRotation: fakes.prepareBackupRotation,
  readSpendShape: fakes.readSpendShape,
  seedRotationDeposit: fakes.seed,
  readStrandedToken: fakes.readStrandedToken,
  creatorLinkFor,
  linkRefundable: fakes.linkRefundable as never,
  recoverSponsoredLink: fakes.recover as never,
}

const OWNER = `0x${"ab".repeat(20)}` as Address

/** The page reads this file drives. */
const READS = fakeReads({
  feeTokenBridgeTuple: async () => ({
    bridgeKey: "dai",
    feeJar: FEE_JAR,
    relayExecutor: RELAY_EXECUTOR,
    l2Token: `0x${"2a".repeat(32)}`,
    portal: `0x${"b0".repeat(20)}`,
    token: L1_DAI,
    oxideWithdrawer: OXIDE_WITHDRAWER,
  }),
  tokenMetadata: async (token: string) =>
    token === L1_DAI ? { symbol: "DAI", decimals: 18 } : undefined,
  multiStepExecutor: async () => EXECUTOR,
  // The L1 a release request's quote reads.
  ...l1Reads(relayL1(OWNER).client),
  portalDomain: async (portal: string) => portalDomain(portal),
  oxideEnv: async () => ({
    resolver: { owner: `0x${"0d".repeat(20)}` },
    env: { factory: fakes.envFactory },
  }),
  bridgeOfToken: async (token: string) => ({
    portal: token === SAVINGS_TOKEN ? SAVINGS_PORTAL : `0x${"b0".repeat(20)}`,
  }),
  txAmountCap: async (portal: string) => (portal === SAVINGS_PORTAL ? 7n * DAI : 2n * DAI),
  teeSignerOfToken: async () => ({}),
  holdings: async () => {
    const savings = (await fakes.savings) as { l2Token: string } | undefined
    return savings ? holdingsOf(savings) : holdingsOf()
  },
  holdingPrice: async () => {
    if (!fakes.price) throw new Error("price unread")
    return fakes.price
  },
})

/** The page's sponsor context: the suite's sponsor for every account. */
const sponsors = { context: async () => fakes.sponsor as never }

/** A test session whose page serves every token through the suite's fake token service. */
const openSession: typeof openTestSession = (values) => {
  const session = openTestSession(values)
  Object.assign(session.page, {
    tokenServices: () => ({ ready: async () => fakes.tokenService }),
    oxideGenerations: fakes.generations,
  })
  return session
}

/** Opens the suite's session over the chain reads, with an estimator that has seen no proofs. */
const openReading = () => {
  const { page } = openSession({ auth: fakeAuth(), sponsors })
  Object.assign(page.chain, READS)
  Object.assign(page, {
    speedupEstimator: fixed("speedupEstimator", { calibrate: async () => undefined }),
  })
}

beforeEach(async () => {
  await seedDeviceKeys({ credentialId: "root-credential" })
  openReading()
})

/**
 * Unlocks the session over `root`: its auth hands out `secretKey` and a signer over the key, and its
 * wallet builds `account` for that signer.
 */
const unlock = (
  root: { qx: string; qy: string },
  account: unknown = {},
  secretKey: unknown = {},
) => {
  const authProvider = {
    getPubkeys: async () => [
      Buffer.from(root.qx.slice(2), "hex"),
      Buffer.from(root.qy.slice(2), "hex"),
    ],
  }
  fakes.keys = { authProvider, account }
  Object.assign(h.auth, { sessionKeys: async () => ({ secretKey, authProvider }) })
}

/** `wallet`, building the unlocked session's account for its signer. */
const sessionWallet = (wallet: unknown) =>
  Object.assign(Object.create(wallet as object), {
    createObsidionAccount: (secretKey: unknown, provider: unknown) => {
      const keys = fakes.keys
      if (keys && provider === keys.authProvider) return keys.account
      return (wallet as ObsidionWallet).createObsidionAccount(secretKey as never, provider as never)
    },
  })

/** The open session over `wallet` and `rotations`, its paylinks and operations its own stores. */
const sessionWith = (rotations: unknown = fakes.store, wallet: unknown = {}): Session =>
  Object.assign(Object.create(openSession()), {
    backupRotations: rotations,
    wallet: fixed("wallet", sessionWallet(wallet)),
  })

describe("buildBackupAddDeps", () => {
  it("creates through the auth service under the session's name, with the pick and the signal, and saves what it made", async () => {
    const secret = Buffer.alloc(32, 7)
    const seen: Record<string, unknown>[] = []
    const creation = { kind: "creation" }
    Object.assign(h.auth, {
      sessionKeys: async () => ({
        secretKey: { toBuffer: () => secret },
        authProvider: { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] },
      }),
      createBackupPasskey: async (
        driver: unknown,
        ceremony: unknown,
        opts: Record<string, unknown>,
      ) => {
        seen.push({ driver, ceremony, ...opts })
        return creation
      },
    })
    const wallet = { createObsidionAccount: async () => ({}) } as unknown as ObsidionWallet
    const signal = new AbortController().signal
    const saved: unknown[] = []
    const save = async (made: unknown) => {
      saved.push(made)
      return "saved"
    }

    const rotations = testRotations()
    const session = sessionWith(rotations, wallet)
    const picked = await buildBackupAddDeps({
      session,
      owner: OWNER,
      choice: "phone",
      upgrade: memoryStore<UpgradeStatus>({ state: "none", registration: false }),
    })
    expect(picked.owner).toBe(OWNER)
    expect(picked.store).toBe(rotations)
    expect(picked.passkey).toBe(session.page.platform.passkey)
    expect(picked.masterKey()).toEqual(new Uint8Array(secret))
    await expect(picked.create(save, signal)).resolves.toBe("saved")
    expect(saved).toEqual([creation])
    expect(seen[0]).toEqual({
      driver: runBackupPasskeyCreation,
      ceremony: expect.anything(),
      userName: "0xabab…abab",
      choice: "phone",
      observe: expect.any(Function),
      signal,
    })

    const unpicked = await buildBackupAddDeps({
      session: sessionWith(rotations, wallet),
      owner: OWNER,
      upgrade: memoryStore<UpgradeStatus>({ state: "none", registration: false }),
    })
    await unpicked.create(save)
    expect(seen[1]).toEqual({
      driver: runBackupPasskeyCreation,
      ceremony: expect.anything(),
      userName: "0xabab…abab",
      observe: expect.any(Function),
    })
  })

  it("reads where the upgrade stands when the add starts, not when its deps were built", async () => {
    Object.assign(h.auth, {
      sessionKeys: async () => ({
        secretKey: { toBuffer: () => Buffer.alloc(32, 7) },
        authProvider: { getPubkeys: async () => [Buffer.alloc(32, 1), Buffer.alloc(32, 2)] },
      }),
    })
    const wallet = { createObsidionAccount: async () => ({}) } as unknown as ObsidionWallet
    const upgrade = memoryStore<UpgradeStatus>({ state: "none", registration: false })
    const deps = await buildBackupAddDeps({
      session: sessionWith(testRotations(), wallet),
      owner: OWNER,
      upgrade,
    })
    expect(deps.upgradeUnfinished()).toBe(false)
    upgrade.set({ state: "running", registration: false })
    expect(deps.upgradeUnfinished()).toBe(true)
  })
})

describe("backupUserName", () => {
  it("uses the tag when the identity has one", () => {
    expect(backupUserName("brave-otter-42", OWNER)).toBe("brave-otter-42")
  })

  it("falls back to a short owner the user handle accepts", () => {
    for (const handle of [undefined, ""]) {
      const name = backupUserName(handle, OWNER)
      expect(name).toBe("0xabab…abab")
      expect(() => encodeUserHandle(name)).not.toThrow()
    }
    expect(() => encodeUserHandle(OWNER)).toThrow()
  })
})

describe("sweepFunding", () => {
  const live = (over: Partial<FundingAmount["breakdown"]> = {}): FundingAmount => {
    const breakdown = {
      withdrawalFee: 10n,
      proverTip: 0n,
      sweepTip: 7n,
      beneficiaryFee: 3n,
      ...over,
    }
    const b = breakdown
    return {
      amount: b.withdrawalFee + b.proverTip + b.sweepTip + b.beneficiaryFee + 1n,
      credited: 1n,
      breakdown,
    }
  }

  it("is what the deposit address holds once the funding is withdrawn: the live amount before a plan, the saved one after", () => {
    expect(sweepFunding(live(), undefined)).toBe(7n + 3n + 1n)
    expect(sweepFunding(live(), "175")).toBe(165n)
  })

  it("keeps for the plan what reaches the deposit address, without the withdrawal's charges", () => {
    expect(depositedAmount(live(), 175n)).toBe(165n)
    expect(depositedAmount(live({ proverTip: 4n }), 175n)).toBe(161n)
  })

  it("refuses a saved funding the route's current charges leave nothing to bridge", () => {
    expect(sweepFunding(live({ sweepTip: 161n }), "175")).toBe(165n)
    expect(sweepFunding(live({ sweepTip: 162n }), "175")).toBeUndefined()
    expect(sweepFunding(live({ withdrawalFee: 165n }), "175")).toBeUndefined()
  })
})

describe("the route check", () => {
  const rotation = persistedRotation(storedRotation())

  const setup = async () => {
    const root = storedRotation().expectedKeys[0]!.key
    unlock(root)
    fakes.store = testRotations()
    openSession({ contractService: {} })
    const wallet = {
      deriveAccountAddress: async () => ({ toString: () => PLAN.address }),
    } as unknown as ObsidionWallet
    return buildBackupFlowDeps({
      reads: FLOW_READS,
      owner: RECORD_OWNER,
      session: sessionWith(undefined, wallet),
    })
  }

  it("parks on the route when the chain refuses the sweep", async () => {
    const deps = await setup()
    // Any refusal the sdk names parks, whichever read raised it.
    fakes.fundingAmount.mockRejectedValueOnce(new RevertingSweepError("does not run", new Error()))
    expect(await deps.route(rotation)).toBe("route")
  })

  it("throws a read that did not complete, so the check is tried again", async () => {
    const deps = await setup()
    const failed = new Error("fetch failed")
    fakes.fundingAmount.mockRejectedValueOnce(failed)
    await expect(deps.route(rotation)).rejects.toBe(failed)
  })
})

describe("signedChangeFor", () => {
  const word = (n: number) => `0x${n.toString(16).padStart(64, "0")}`
  const rotation = {
    expectedKeys: [{ key: { qx: word(14), qy: word(15) } }],
    builtOver: { l2Address: word(10) },
    add: { pubkey: { qx: word(21), qy: word(22) } },
  }
  const root = `${word(14).slice(2)}${word(15).slice(2)}`

  it("refuses a session signed in with another passkey", () => {
    const other = `${word(21).slice(2)}${word(22).slice(2)}`
    const firstPasskey = expect.objectContaining({ code: "account.firstPasskeyRequired" })
    expect(() => signedChangeFor(rotation, other)).toThrow(firstPasskey)
    expect(() => signedChangeFor({ ...rotation, expectedKeys: [] }, root)).toThrow(firstPasskey)
  })

  it("refuses a record with nothing signed", () => {
    expect(() => signedChangeFor(undefined, root)).toThrow("nothing signed")
  })
})

/** One try of a move send, as the rotation flow hands it to the send it makes. */
const attempt = (over: Partial<MoveAttempt> = {}): MoveAttempt => ({
  operationId: "op-move",
  prompt: true,
  claim: async () => undefined,
  onTxHash: vi.fn(),
  ...over,
})

describe("the move's send", () => {
  beforeEach(() => {
    // The send runs as its Operation, which needs a session whose stores load.
    closeTestSession()
    openReading()
  })

  /** Flow deps over a rerooted record whose one-key and two-key accounts are the signed change's. */
  const moveDeps = async () => {
    const rotation = storedRotation()
    const root = rotation.expectedKeys[0]!.key
    const source = rotation.builtOver.l2Address
    unlock(root, { getAddress: () => ({ toString: () => source }) })
    const store = testRotations()
    await store.put(signedRecord({ phase: "rerooted" }))
    fakes.store = store
    const contractService = { contractService: true }
    openSession({ contractService: contractService })
    // The one-key account is the signed change's source; the two-key address is the plan's.
    const wallet = {
      deriveAccountAddress: async (_secret: unknown, set: string[]) => ({
        toString: () => (set.length === 1 ? source : PLAN.address),
      }),
      createObsidionAccount: async () => ({ getAddress: () => ({ toString: () => source }) }),
      node: {},
    } as unknown as ObsidionWallet
    const session = sessionWith(undefined, wallet)
    return {
      deps: await buildBackupFlowDeps({ reads: FLOW_READS, owner: RECORD_OWNER, session }),
      session,
      wallet,
      contractService,
    }
  }

  it("gives the root key the send's signal while it sends, and none after", async () => {
    let signalOf: (() => AbortSignal | undefined) | undefined
    const providerFor = h.auth.providerFor
    h.auth.providerFor = (passkey: { signal?: () => AbortSignal | undefined }) => {
      signalOf = passkey.signal
      return {}
    }
    const asked: (AbortSignal | undefined)[] = []
    fakes.tokenService.sendTokenSponsored.mockImplementationOnce(async () => {
      asked.push(signalOf?.())
    })
    try {
      const { deps } = await moveDeps()
      const screen = new AbortController()
      await deps.move.send({ token: "tok", amount: "1" }, attempt({ signal: screen.signal }))
      expect(asked).toEqual([screen.signal])
      expect(signalOf?.()).toBeUndefined()
    } finally {
      h.auth.providerFor = providerFor
    }
  })

  it("names a send of Savings' shares on its Operation by their dollars at the holding's price", async () => {
    fakes.savings = Promise.resolve({ l2Token: SAVINGS_TOKEN })
    fakes.price = {
      sharePrice: (107n * DAI) / 100n,
      shareDecimals: 18,
      shareSymbol: "sUSDS",
      assetDecimals: 18,
      assetSymbol: "USDS",
      readAt: 0,
    }
    try {
      const { deps, session } = await moveDeps()
      await deps.move.send({ token: SAVINGS_TOKEN, amount: (100n * DAI).toString() }, attempt())
      const op = (await loadRecords(session.operations.view)).find(
        (r) => r.operationId === "op-move",
      )
      expect(op?.summary).toBe(fmt(copy.moves.toNewAccount, { amount: "$107.00" }))
    } finally {
      fakes.savings = Promise.resolve(undefined)
      fakes.price = undefined
    }
  })
})

describe("the move's paylinks", () => {
  const rotation = storedRotation()
  const source = rotation.builtOver.l2Address
  /** Link `n`'s fragment, which carries its secret. */
  const fragment = (n: number) =>
    encodePaylinkInline({
      secret: new Fr(BigInt(n)),
      paylinkType: "paylinkDirect",
      classId: new Fr(2n),
      chainId: 31337,
      fallbackKeyHash: new Fr(3n),
      rollupVersion: 1,
      escrowTagSecret: Grumpkin.generator,
    })
  /** Link `n` the one-key account made, filed under the record id its fragment names. */
  const link = (n: number, over: Partial<PaylinkRecord> = {}): PaylinkRecord => ({
    id: linkIdFor(decodePaylinkInline(fragment(n))),
    timestamp: 1_000,
    flavor: "direct",
    txHash: word(n),
    payToEmailSecret: word(0x500 + n),
    paylink: `https://wallet.example/link#${fragment(n)}`,
    fallbackSecret: "0x55",
    obsidionAccountAddress: source,
    untilClaimable: 4_000_000_000,
    refundableUntil: 4_000_000_000,
    amountAtomic: 10n ** 18n,
    ...over,
  })

  beforeEach(() => {
    // The suite's session outlives each test; the links need one whose stores load.
    closeTestSession()
    openReading()
  })

  /** The flow's deps over a rerooted record, and their session, whose paylinks hold `links`. */
  const linkDeps = async (...links: PaylinkRecord[]) => {
    const root = rotation.expectedKeys[0]!.key
    unlock(root, { getAddress: () => ({ toString: () => source }) })
    const store = testRotations()
    await store.put(signedRecord({ phase: "rerooted" }))
    fakes.store = store
    openSession({ contractService: {} })
    const wallet = {
      deriveAccountAddress: async (_secret: unknown, set: string[]) => ({
        toString: () => (set.length === 1 ? source : PLAN.address),
      }),
      createObsidionAccount: async () => ({ getAddress: () => ({ toString: () => source }) }),
      node: {},
      networkId: "0xnet",
    } as unknown as ObsidionWallet
    const session = sessionWith(undefined, wallet)
    for (const row of links) await session.paylinks.put(row)
    const deps = await buildBackupFlowDeps({ reads: FLOW_READS, owner: RECORD_OWNER, session })
    return { session, deps }
  }

  it("lists the one-key account's open links, leaving out another account's and a create in flight", async () => {
    const { session, deps } = await linkDeps(
      link(1),
      link(2, { obsidionAccountAddress: `0x${"99".repeat(32)}` }),
      link(4, { isRefunded: true }),
    )
    await session.operations.begin({ operationId: "op-c", flow: "paylink-create", summary: "$1" })
    await session.operations.apply("op-c", { type: "sent", txHash: word(3) })
    await session.paylinks.put(link(3, { operationId: "op-c" }))
    expect(await deps.move.links()).toEqual([fragment(1)])
  })

  it("lists a link a recipient claimed while no checkpoint holds the claim, which a reorg can undo", async () => {
    const { deps } = await linkDeps(
      link(1),
      link(5, { isClaimed: true, claimedBy: "chain" }),
      link(6, { isClaimed: true, claimedBy: "chain" }),
    )
    fakes.linkRefundable.mockImplementation(async (_deps: unknown, _row: unknown, at: unknown) =>
      at === fragment(5) ? ("spending" as never) : ("spent" as never),
    )
    try {
      expect(await deps.move.links()).toEqual([fragment(1), fragment(5)])
    } finally {
      fakes.linkRefundable.mockImplementation(async () => "now" as const)
    }
  })

  it("finds a listed link again by its secret when it checks it, as the store holds it then", async () => {
    const { session, deps } = await linkDeps(link(1))
    const [listed] = await deps.move.links()
    // The rescan saw the recipient's claim since the listing.
    const claimed = await session.paylinks.apply(link(1).id, {
      type: "claimed",
      at: 2_000,
      refundInFlight: false,
      by: "chain",
    })
    await deps.move.refundable(listed!)
    expect(fakes.linkRefundable.mock.calls.at(-1)?.slice(1)).toEqual([claimed, fragment(1)])
  })

  it("takes a link back again after a reorg dropped its refund, once its record has lost the URL", async () => {
    const { session, deps } = await linkDeps(link(1))
    const [listed] = await deps.move.links()
    // An included refund drops the URL from the link.
    const refunded = await session.paylinks.apply(link(1).id, { type: "refunded" })
    expect(refunded?.paylink).toBeUndefined()
    await deps.move.refundable(listed!)
    expect(fakes.linkRefundable.mock.calls.at(-1)?.slice(1)).toEqual([refunded, fragment(1)])
    await deps.move.refund(listed!, attempt())
    expect(fakes.recover.mock.calls.at(-1)?.[1]).toBe(fragment(1))
  })

  it("takes a link back as the one-key account, its hash checkpointed by the flow first", async () => {
    let signalOf: (() => AbortSignal | undefined) | undefined
    const providerFor = h.auth.providerFor
    h.auth.providerFor = (passkey: { signal?: () => AbortSignal | undefined }) => {
      signalOf = passkey.signal
      return {}
    }
    const asked: (AbortSignal | undefined)[] = []
    fakes.recover.mockImplementationOnce(async () => {
      asked.push(signalOf?.())
      return "0xrefund"
    })
    try {
      const { session, deps } = await linkDeps(link(1))
      const onTxHash = vi.fn()
      const screen = new AbortController()
      await deps.move.refund(fragment(1), attempt({ onTxHash, signal: screen.signal }))
      const [paylinkDeps, at, onStage, passed] = fakes.recover.mock.calls.at(-1) as [
        { account: { getAddress(): unknown } },
        ...unknown[],
      ]
      expect(String(paylinkDeps.account.getAddress())).toBe(source)
      expect([at, onStage, passed]).toEqual([fragment(1), undefined, onTxHash])
      expect(asked).toEqual([screen.signal])
      expect(signalOf?.()).toBeUndefined()
      expect(await deps.move.refundable(fragment(1))).toBe("now")
      expect(fakes.linkRefundable.mock.calls.at(-1)?.slice(1)).toEqual([
        await session.paylinks.get(link(1).id),
        fragment(1),
      ])
    } finally {
      h.auth.providerFor = providerFor
    }
  })
  it.each([
    ["in the background when the pay's approval covers it", false, false],
    ["as the user's own when it asks the user", true, true],
  ])("takes a link back %s", async (_, prompt, listed) => {
    const { session, deps } = await linkDeps(link(1))
    fakes.recover.mockImplementationOnce(recoverSponsoredLink as never)
    const { operations } = session
    let running: { listed: boolean; tabBound: boolean } | undefined
    // The claim runs once the refund's Operation began, and its throw stops the refund there.
    const stop = new Error("stop")
    const claim = async () => {
      running = {
        listed: operations.running.get().some((op) => op.operationId === "op-move"),
        tabBound: operations.tabBound.get()?.operationId === "op-move",
      }
      throw stop
    }
    await expect(deps.move.refund(fragment(1), attempt({ prompt, claim }))).rejects.toBe(stop)
    expect(running).toEqual({ listed, tabBound: listed })
  })
})

describe("the move's tokens", () => {
  /** Flow deps over a rerooted record, built with `savings` as the deployment's Savings read. */
  const flowDeps = async (savings: Promise<unknown>) => {
    fakes.savings = savings
    const rotation = storedRotation()
    const root = rotation.expectedKeys[0]!.key
    unlock(root, { getAddress: () => rotation.builtOver.l2Address })
    const store = testRotations()
    await store.put(signedRecord({ phase: "rerooted" }))
    fakes.store = store
    fakes.client = { getBlockNumber: async () => 99n }
    openSession({ contractService: {} })
    const wallet = {
      deriveAccountAddress: async () => ({ toString: () => PLAN.address }),
      node: { getL1Constants: async () => ({ epochDuration: 32, slotDuration: 36 }) },
    } as unknown as ObsidionWallet
    return buildBackupFlowDeps({
      reads: FLOW_READS,
      owner: RECORD_OWNER,
      session: sessionWith(undefined, wallet),
    })
  }

  it("builds while Savings is still being read, then moves both tokens, each under its own cap", async () => {
    let read!: (tuple: unknown) => void
    const deps = await flowDeps(new Promise((resolve) => (read = resolve)))
    const tokens = deps.move.tokens()
    read({ l2Token: SAVINGS_TOKEN })
    expect(await tokens).toEqual([MAIN_TOKEN, SAVINGS_TOKEN])
    expect(await deps.move.cap(MAIN_TOKEN)).toBe(2n * DAI)
    expect(await deps.move.cap(SAVINGS_TOKEN)).toBe(7n * DAI)
  })

  it("moves Main Account's token alone where the deployment has no Savings", async () => {
    const deps = await flowDeps(Promise.resolve(undefined))
    expect(await deps.move.tokens()).toEqual([MAIN_TOKEN])
  })

  it("plans the sends over Main Account's balance and Savings' shares, and the add's time over the rollup's epoch", async () => {
    // The suite's session outlives each test; a fresh one loads the identity this test saves.
    closeTestSession()
    openReading()
    await setIdentity({ address: storedRotation().builtOver.l2Address })
    const deps = await flowDeps(Promise.resolve({ l2Token: SAVINGS_TOKEN }))
    const held = { [MAIN_TOKEN]: 3n * DAI, [SAVINGS_TOKEN]: 10n * DAI }
    fakes.readSpendShape.mockImplementation(async (_wallet, { token }: { token: string }) => ({
      notes: [held[token]],
      depositTotal: 0n,
      balance: held[token],
    }))
    fakes.prepareBackupRotation.mockResolvedValue({
      rotation: { intent: { nonce: 1n }, sharedSecretSalt: word(3), deployArgs: {}, sipa: SIPA },
      builtOver: {},
      expectedKeys: [],
      implementation: addr(0x1e),
      add: {},
    })
    const breakdown = { withdrawalFee: 1n, proverTip: 0n }
    fakes.fundingAmount.mockResolvedValue({ amount: 10n, credited: 5n, breakdown })
    const record = signedRecord({ phase: "created" })
    const { plan } = await deps.prepare({
      ...record,
      backup: { ...record.backup, credentialId: "AQID" },
    })
    // Main's 3 under a cap of 2 is two sends; Savings' 10 under a cap of 7 is two more.
    expect(plan.moves).toBe(4)
    // No burns yet and no proofs this node can show: 600 s, 32 slots of 36 s, 300 s, 15 min.
    expect(plan.takesMs).toBe(2_952_000)
  })
})

describe("the funding", () => {
  const rotation = storedRotation()
  const source = rotation.builtOver.l2Address
  const entry = {
    attemptId: "attempt-1",
    localId: fundingLocalId("attempt-1"),
    operationId: "withdraw-attempt-1",
    session: "life-1",
  }
  type Plan = typeof PLAN & { proverTip?: string }
  /** Where a faster funding lands: its checkpoint, and a standard proof 45 minutes after the node's clock. */
  const FASTER = { checkpointIndex: 3, standardAt: 2_000_000_000 + 2_700 }
  /** The session the deps run over, read back for what the burn persisted. */
  let open: Session
  /** What the burn owes the session's refuel task. */
  let owed: ReturnType<typeof vi.spyOn>
  /** The deployment the fee token bridge's tuple names. */
  const DEPLOYMENT = {
    portal: `0x${"b0".repeat(20)}`,
    l2Token: `0x${"2a".repeat(32)}`,
    executor: EXECUTOR.address,
  }

  beforeEach(() => {
    // The suite's session outlives each test; the burn's operation needs one whose stores load.
    closeTestSession()
    const { page } = openSession({ auth: fakeAuth(), sponsors })
    Object.assign(page.chain, READS)
    Object.assign(page, {
      speedupEstimator: fixed("speedupEstimator", { estimate: async () => FASTER }),
    })
    fakes.tokenService.exitToL1PrivateSponsored.mockClear()
  })

  /**
   * Flow deps over a published record with `plan`; the burn runs as an operation through the
   * gateway, over the session's stores.
   */
  const fundDeps = async (plan: Plan) => {
    const root = rotation.expectedKeys[0]!.key
    unlock(root, { getAddress: () => AztecAddress.fromStringUnsafe(source) })
    const store = testRotations()
    await store.put(signedRecord({ phase: "published", plan }))
    fakes.store = store
    fakes.client = { getBlockNumber: async () => 99n, chain: { id: 11155111 } }
    fakes.tuple = {
      factory: addr(0xfa),
      token: addr(0xd4),
      portal: addr(0x90),
      metadataRegistry: addr(0x3e),
      namePortal: addr(0x4e),
    }
    const wallet = {
      networkId: "0xnet",
      deriveAccountAddress: async (_secret: unknown, set: string[]) => ({
        toString: () => (set.length === 1 ? source : PLAN.address),
      }),
      createObsidionAccount: async () => ({ getAddress: () => ({ toString: () => source }) }),
      node: releaseNode({}),
      advance: async () => {},
      ...allowanceReads(() => fakes.spendable ?? SPONSOR.allowance),
    } as unknown as ObsidionWallet
    // The burn reads its wallet off the session it runs in.
    openSession({ contractService: {} })
    open = sessionWith(store, wallet)
    owed = vi.spyOn(open, "oweFpcRefuel")
    return {
      deps: await buildBackupFlowDeps({ reads: FLOW_READS, owner: RECORD_OWNER, session: open }),
      store,
    }
  }
  const burnCall = () =>
    fakes.tokenService.exitToL1PrivateSponsored.mock.calls[0] as unknown as [
      { toString(): string },
      string,
      unknown,
      { proverTip?: bigint; useRawAmount: boolean; withdrawal: WithdrawalOptions },
    ]
  const persisted = () => open.withdrawals.get(entry.localId)

  it("burns a faster plan's price into the fee jar's cut through the deployment's MultiStepExecutor, checkpoints the hash before the node takes it, and persists the record with the price", async () => {
    const price = (4n * DAI) / 10n
    const plan = {
      ...PLAN,
      fundingAmount: (BigInt(PLAN.fundingAmount) + price).toString(),
      proverTip: price.toString(),
    }
    const { deps, store } = await fundDeps(plan)
    const checkpointed: string[] = []
    let seeded: string | undefined
    fakes.tokenService.exitToL1PrivateSponsored.mockImplementationOnce(async (...args) => {
      const { onTxHash } = args[3] as { onTxHash: (txHash: string) => Promise<void> }
      await onTxHash(fakes.burnHash)
      seeded = (await persisted())?.phase
      return { txHash: fakes.burnHash, blockNumber: 7 }
    })
    await deps.fund((await store.get(RECORD_OWNER))!, entry, async (txHash) => {
      checkpointed.push(txHash)
    })
    expect(checkpointed).toEqual([fakes.burnHash])
    expect(seeded).toBe("submitting")
    const [to, amount, sponsor, options] = burnCall()
    expect(to.toString()).toBe(SIPA)
    expect(amount).toBe(plan.fundingAmount)
    expect(sponsor).toBe(fakes.sponsor)
    // The portal pays no prover: the price rides the fee, and the request offers the prover AZTEC.
    expect(options.proverTip).toBeUndefined()
    expect(options.useRawAmount).toBe(true)
    const { executorPayout, release } = options.withdrawal
    expect(executorPayout).toMatchObject({
      deployment: { executor: EXECUTOR },
      fee: WITHDRAWAL_FEES.dai! + price,
    })
    expect(release.latency).toEqual({
      tip: priceLatencyTip(release.quote.inputs, BigInt(FASTER.checkpointIndex)),
      deadline: BigInt(FASTER.standardAt - 60),
    })
    const stored = (await persisted())!
    expect(stored).toMatchObject({
      localId: entry.localId,
      intent: "backup",
      recipient: SIPA,
      amount: "2.4",
      rawAmount: plan.fundingAmount,
      withdrawalFee: WITHDRAWAL_FEES.dai!.toString(),
      proverTip: price.toString(),
      tokenSymbol: "DAI",
      tokenDecimals: 18,
      deployment: DEPLOYMENT,
      phase: "l2_mined",
      l2TxHash: fakes.burnHash,
      blockNumber: 7,
    })
    expect(stored.relayerTip).toBeUndefined()
    expect(await open.operations.get(stored.operationId!)).toMatchObject({
      flow: "withdraw",
      state: "settled",
    })
    // The sponsor's bookkeeping runs once the burn mined.
    expect(owed).toHaveBeenCalledTimes(1)
  })

  it("burns the fee alone for a plan without a faster price, and persists no field for one", async () => {
    const { deps, store } = await fundDeps(PLAN)
    await deps.fund((await store.get(RECORD_OWNER))!, entry, vi.fn())
    const [, amount, , options] = burnCall()
    expect(amount).toBe(PLAN.fundingAmount)
    expect(options.withdrawal.executorPayout?.fee).toBe(WITHDRAWAL_FEES.dai)
    expect(options.withdrawal.release.latency).toBeUndefined()
    const record = (await persisted())!
    expect(record).toMatchObject({ rawAmount: PLAN.fundingAmount, phase: "l2_mined" })
    expect("proverTip" in record).toBe(false)
  })

  it("refuses a funding whose release request the allowance cannot pay, before anything is sent", async () => {
    const { deps, store } = await fundDeps(PLAN)
    fakes.spendable = 1n
    try {
      await expect(
        deps.fund((await store.get(RECORD_OWNER))!, entry, async () => {}),
      ).rejects.toMatchObject({ code: "sponsorship.allowanceExhausted" })
    } finally {
      fakes.spendable = undefined
    }
    expect(fakes.tokenService.exitToL1PrivateSponsored).not.toHaveBeenCalled()
    expect(await persisted()).toBeUndefined()
  })

  it("runs the sweep over what reaches the deposit address, the charges and stored price off", async () => {
    const charges = { withdrawalFee: 10n, sweepTip: 7n, beneficiaryFee: 3n }
    fakes.fundingAmount.mockImplementation(
      async (_client: unknown, { proverTip }: { proverTip: bigint }) => ({
        amount: BigInt(PLAN.fundingAmount) + proverTip,
        credited: 0n,
        breakdown: { ...charges, proverTip },
      }),
    )
    // What the deposit address holds once the standard funding is released, less its fee.
    const held = BigInt(PLAN.fundingAmount) - charges.withdrawalFee
    const faster = await fundDeps({
      ...PLAN,
      fundingAmount: (BigInt(PLAN.fundingAmount) + 400n).toString(),
      proverTip: "400",
    })
    try {
      fakes.sweepNeeds = held
      expect(await faster.deps.route(persistedRotation(rotation))).toBe("ok")
      // Run over the gross funding, or with the price left on, the sweep would hold this much.
      fakes.sweepNeeds = held + 1n
      expect(await faster.deps.route(persistedRotation(rotation))).toBe("route")
    } finally {
      fakes.sweepNeeds = 0n
    }
  })

  it("answers whether one transfer of Main Account's token covers an amount, Savings left unread", async () => {
    fakes.savings = Promise.resolve({ l2Token: SAVINGS_TOKEN })
    fakes.readSpendShape
      .mockReset()
      .mockResolvedValue({ notes: [3n * DAI], depositTotal: 0n, balance: 3n * DAI })
    const { deps } = await fundDeps(PLAN)
    const fits = await deps.fundable()
    expect(fits(2n * DAI)).toBe(true)
    expect(fits(2n * DAI + 1n)).toBe(false)
    expect(fakes.readSpendShape).toHaveBeenCalledTimes(1)
    expect(fakes.readSpendShape).toHaveBeenCalledWith(
      expect.anything(),
      { token: MAIN_TOKEN },
      expect.anything(),
    )
    // Twenty notes of 0.1 DAI: the balance covers 2 DAI, the eighteen notes one transfer proves
    // do not.
    fakes.readSpendShape.mockResolvedValue({
      notes: Array.from({ length: 20 }, () => DAI / 10n),
      depositTotal: 0n,
      balance: 2n * DAI,
    })
    const fragmented = await deps.fundable()
    expect(fragmented((18n * DAI) / 10n)).toBe(true)
    expect(fragmented(2n * DAI)).toBe(false)
    fakes.readSpendShape.mockResolvedValue({ notes: [], depositTotal: 0n, balance: 0n })
    expect((await deps.fundable())(1n)).toBe(false)
    fakes.savings = Promise.resolve(undefined)
  })

  it("fails the fit read that does not answer in time", async () => {
    vi.useFakeTimers()
    try {
      fakes.readSpendShape.mockImplementation(() => new Promise(() => {}))
      const { deps } = await fundDeps(PLAN)
      let settled: string | undefined
      void deps.fundable().then(
        () => (settled = "answered"),
        () => (settled = "failed"),
      )
      await vi.advanceTimersByTimeAsync(14_999)
      expect(settled).toBeUndefined()
      await vi.advanceTimersByTimeAsync(1)
      expect(settled).toBe("failed")
    } finally {
      vi.useRealTimers()
      fakes.readSpendShape.mockResolvedValue({ notes: [], depositTotal: 0n, balance: 0n })
    }
  })
})

describe("the stranded deposit's recovery", () => {
  const tuple = { factory: addr(0xfa), token: addr(0xd4), portal: addr(0x90) }
  const secretKey = new Fr(5n)
  // The account the bootstrap key predicts under the factory the recovery checks.
  const owner = predictAccountAddressLocally(
    ACCOUNT_FACTORY as Address,
    deriveBootstrapKey(secretKey).address,
  )
  const record = signedRecord({
    owner,
    phase: "attention",
    attention: "stranded",
    suspended: "funded",
  })

  const setup = async (envFactory = ACCOUNT_FACTORY) => {
    const store = testRotations()
    await store.put(record)
    const root = storedRotation().expectedKeys[0]!.key
    fakes.store = store
    unlock(root, {}, secretKey)
    fakes.client = { getBlockNumber: async () => 99n }
    fakes.tuple = tuple
    fakes.envFactory = envFactory
    fakes.seed.mockReset().mockResolvedValue({ sipaAddress: SIPA })
    fakes.readStrandedToken.mockReset().mockResolvedValue({ balance: "1.4" })
    fakes.generations.mockReset()
    openSession({ contractService: {} })
    return buildBackupFlowDeps({ reads: FLOW_READS, owner, session: sessionWith() })
  }

  it("reads the latest recovery at the deposit address", async () => {
    const deps = await setup()
    fakes.observe.mockResolvedValue({
      observed: new Map([
        [
          SIPA.toLowerCase(),
          { sweeps: [], outflows: [], recoveries: [{ txHash: word(1) }, { txHash: word(2) }] },
        ],
      ]),
      strays: [],
    })
    expect(await deps.l1.recovery(SIPA, 50)).toBe(word(2))
    expect(fakes.observe).toHaveBeenCalledWith(fakes.client, {
      portals: [tuple.portal],
      tokens: [tuple.token],
      subjects: [
        {
          address: SIPA,
          commitment: storedRotation().intent.recipientCommitment,
          fromBlock: 50n,
          inflows: false,
        },
      ],
      head: 99n,
    })
    fakes.observe.mockResolvedValue({ observed: new Map(), strays: [] })
    await expect(deps.l1.recovery(SIPA, 50)).rejects.toThrow("did not complete")
  })

  it("reads a transaction's block from its receipt: none before it has one, and other failures throw", async () => {
    const deps = await setup()
    const getTransactionReceipt = vi.fn(async () => ({ blockNumber: 120n, blockHash: word(3) }))
    Object.assign(fakes.client as object, { getTransactionReceipt })
    expect(await deps.l1.txBlock(word(1))).toEqual({ blockNumber: 120, blockHash: word(3) })
    expect(getTransactionReceipt).toHaveBeenCalledWith({ hash: word(1) })
    getTransactionReceipt.mockRejectedValueOnce(
      new TransactionReceiptNotFoundError({ hash: word(1) }),
    )
    expect(await deps.l1.txBlock(word(1))).toBeUndefined()
    const down = new Error()
    getTransactionReceipt.mockRejectedValueOnce(down)
    await expect(deps.l1.txBlock(word(1))).rejects.toBe(down)
  })

  it("reads the settled block a fixed depth behind the tip, floored at genesis", async () => {
    const deps = await setup()
    const getBlockNumber = vi.fn(async () => 100n)
    const getBlock = vi.fn(async ({ blockNumber }: { blockNumber: bigint }) => ({
      number: blockNumber,
      hash: word(4),
    }))
    Object.assign(fakes.client as object, { getBlockNumber, getBlock })
    expect(await deps.l1.settledBlock()).toEqual({ number: 99, hash: word(4) })
    expect(getBlock).toHaveBeenLastCalledWith({ blockNumber: 99n })
    getBlockNumber.mockResolvedValue(1n)
    expect(await deps.l1.settledBlock()).toEqual({ number: 0, hash: word(4) })
  })

  it("counts a block settled while its hash holds at the settled depth, never on a failed read", async () => {
    const deps = await setup()
    const getBlockNumber = vi.fn(async () => 100n)
    const getBlock = vi.fn(async () => ({ hash: word(3) }))
    Object.assign(fakes.client as object, { getBlockNumber, getBlock })
    expect(await deps.l1.isSettled({ blockNumber: 99, blockHash: word(3) })).toBe(true)
    expect(await deps.l1.isSettled({ blockNumber: 100, blockHash: word(3) })).toBe(false)
    expect(await deps.l1.isSettled({ blockNumber: 99, blockHash: word(5) })).toBe(false)
    const down = new Error()
    getBlockNumber.mockRejectedValueOnce(down)
    await expect(deps.l1.isSettled({ blockNumber: 99, blockHash: word(3) })).rejects.toBe(down)
  })

  it("reads the deposit balance and the portal's release at the settled block's number", async () => {
    const deps = await setup()
    const readContract = vi.fn(async () => 7n)
    const getBlock = vi.fn(async () => ({ number: 99n, hash: word(4) }))
    Object.assign(fakes.client as object, {
      getBlockNumber: async () => 100n,
      getBlock,
      readContract,
    })
    const at = { number: 99, hash: word(4) }
    expect(await deps.l1.sipaBalance(SIPA, at)).toBe(7n)
    expect(readContract).toHaveBeenLastCalledWith(
      expect.objectContaining({ functionName: "balanceOf", blockNumber: 99n }),
    )
    await deps.l1.sipaBalance(SIPA, "latest")
    expect(readContract).toHaveBeenLastCalledWith(
      expect.objectContaining({ functionName: "balanceOf", blockTag: "latest" }),
    )
    await deps.l1.sipaBalance(SIPA)
    expect(getBlock).toHaveBeenCalledWith({ blockNumber: 99n })
    expect(readContract).toHaveBeenLastCalledWith(expect.objectContaining({ blockNumber: 99n }))
    readContract.mockResolvedValueOnce(true as never)
    expect(await deps.l1.releaseSettled(word(7), at)).toBe(true)
    expect(readContract).toHaveBeenLastCalledWith(
      expect.objectContaining({ functionName: "$isWithdrawalSpent", blockNumber: 99n }),
    )
  })

  it("names a failed read with its cause, and passes an empty address through", async () => {
    const deps = await setup()
    const unread = new Error("Switch networks and try again.")
    fakes.readStrandedToken.mockRejectedValueOnce(unread)
    await expect(deps.strandedDeposit(record)).rejects.toMatchObject({
      code: "recovery.depositUnread",
      cause: unread,
    })
    fakes.readStrandedToken.mockRejectedValueOnce(new WalletError("recovery.depositEmpty"))
    await expect(deps.strandedDeposit(record)).rejects.toMatchObject({
      code: "recovery.depositEmpty",
    })
    fakes.seed.mockRejectedValueOnce(new Error("nothing signed to publish"))
    await expect(deps.strandedDeposit(record)).rejects.not.toMatchObject({
      code: "recovery.depositUnread",
    })
  })

  it("names the factory of an account an earlier generation made from the deployment's catalog, once", async () => {
    const deps = await setup(addr(0x01))
    fakes.generations.mockResolvedValue({
      catalog: [{ accountFactory: addr(0x02) }, { accountFactory: ACCOUNT_FACTORY }],
    })
    await deps.strandedDeposit(record)
    await deps.strandedDeposit(record)
    expect(fakes.seed).toHaveBeenLastCalledWith(
      expect.objectContaining({ accountFactory: ACCOUNT_FACTORY }),
    )
    expect(fakes.generations).toHaveBeenCalledTimes(1)

    const missing = await setup(addr(0x01))
    fakes.generations.mockResolvedValue({ catalog: [{ accountFactory: addr(0x02) }] })
    await expect(missing.strandedDeposit(record)).rejects.toThrow("no account factory")
    await expect(missing.strandedDeposit(record)).rejects.toThrow("no account factory")
    expect(fakes.generations).toHaveBeenCalledTimes(2)
  })
})

describe("the re-root", () => {
  it("points the identity at the two-key account, keeping its tag", async () => {
    const source = storedRotation().builtOver.l2Address
    await seedDeviceKeys({ storageId: "rotating", credentialId: "root-credential" })
    Object.assign(openSession({ auth: fakeAuth(), sponsors }).page.chain, READS)
    await setIdentity({ handle: "taga", address: source })
    const root = storedRotation().expectedKeys[0]!.key
    unlock(root, { getAddress: () => ({ toString: () => source }) })
    fakes.store = testRotations()
    openSession({ contractService: {} })
    Object.assign(h.auth, {
      accountRecord: async () => undefined,
      stageRecoveryMetadata: async () => {},
      recordLearned: async () => {},
      holdsSession: () => () => true,
      commitSecret: async () => 1,
      sessionHeld: () => true,
    })
    const twoKey = { toString: () => PLAN.address }
    const wallet = {
      deriveAccountAddress: async () => twoKey,
      createObsidionAccount: async () => ({
        getAddress: () => twoKey,
        getCompleteAddress: () => ({ toString: () => `0x${"2b".repeat(288)}` }),
      }),
    } as unknown as ObsidionWallet
    // The session runs no Task, so the replay never reads; this account holds no Savings move.
    const session = Object.assign(sessionWith(undefined, wallet), {
      savingsReplayed: memoryStore(true).readonly,
    })
    await vi.waitFor(() => {
      expect(session.moves.view.get().loaded && session.withdrawals.list.get().hydrated).toBe(true)
    })
    const deps = await buildBackupFlowDeps({ reads: FLOW_READS, owner: RECORD_OWNER, session })

    await deps.reroot(signedRecord(), async () => {})

    expect(await savedIdentity()).toMatchObject({ handle: "taga", address: PLAN.address })
  })
})
