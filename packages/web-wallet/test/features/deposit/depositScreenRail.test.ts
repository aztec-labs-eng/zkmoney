// @vitest-environment node
/**
 * The deposit screen's rail over a deployment whose DAI bridge takes verified deposits: which
 * address the screen hands out, when a hand-out waits, and when a shown verified address takes
 * deposits. A verified address swaps nothing, so only DAI goes to one.
 */
import { describe, expect, it, vi } from "vitest"
import type { Address, Hex } from "viem"
import { WalletError } from "@obsidion/core/errors"
import { pinnedOxideDeployment, type SipaIntentName } from "@obsidion/core/oxide"
import type { HeldCredential } from "@obsidion/sdk"
import {
  createProver,
  derived,
  memoryStore,
  selectVerifiedRoutes,
  VERIFIED_DEPOSIT_MARGIN_SECONDS,
  verifiedSipaSet,
  type DepositDisplayFacts,
  type DepositQuoteRail,
  type DepositTokenOption,
  type IdentityView,
  type L1WalletView,
  type OperationRecord,
  type PendingRegistrationRecord,
  type QueryState,
  type RecordSet,
  type SipaDeposit,
  type UnresolvedSend,
  type VerifiedFillRun,
} from "@obsidion/front-core"
import {
  openDepositScreenFlow,
  type DepositScreenFlow,
  type DepositScreenVerified,
} from "@obsidion/wallet-features/flows/deposit/depositScreenFlow"
import { depositScreenStart } from "@obsidion/wallet-features/flows/deposit/depositScreenTransition"
import { sipaPoolDeployment } from "@obsidion/wallet-features/flows/deposit/sipaAddresses"
import type { DepositAddress } from "@obsidion/wallet-features/sipa/depositTarget"
import { selectCredential } from "@obsidion/wallet-features/verified/credential"
import { testPlatform } from "../../support/page"
import { testQuery } from "../../support/query"

const L2 = `0x${"cd".repeat(32)}` as Hex
const coin = (symbol: string, n: number, settlesIn?: Address): DepositTokenOption => {
  const address = `0x${n.toString(16).repeat(40)}` as Address
  return { address, symbol, decimals: 18, settlesIn: settlesIn ?? address, swapped: !!settlesIn }
}
const DAI = coin("DAI", 0xd)
/** A coin the DAI row swaps in: its SIPA settles it as DAI. */
const USDC = coin("USDC", 0xc, DAI.address)
const FEATURE = "fea-verified"
const PORTAL = `0x${"a9".repeat(20)}`
const PROFILE = { oxide: { verified: FEATURE }, domain: "zk.money" }
/** A deployment whose DAI bridge takes verified deposits. */
const DEPLOYMENT = pinnedOxideDeployment(
  {
    schemaVersion: "5",
    deployments: [
      {
        label: "sandbox",
        deployedAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        chainId: "31337",
        rollupVersion: "1",
        enclaveUrl: "http://localhost:5071/rpc",
        forwardingTable: `0x${"fb".repeat(20)}`,
        bridges: [
          {
            key: "dai",
            bridgeId: "brg-dai",
            token: DAI.address,
            portal: PORTAL,
            l2Token: `0x${"d0".repeat(32)}`,
            verification: {
              depositAuth: `0x${"d1".repeat(32)}`,
              tiers: [
                {
                  tier: 0,
                  credentials: `0x${"c1".repeat(32)}`,
                  policyId: 0,
                  depositLimit: "50000000000000000000000",
                },
              ],
            },
          },
        ],
        features: {
          [FEATURE]: {
            project: "verified",
            bridges: { dai: "brg-dai" },
            contracts: {
              depositSIPAFactory: `0x${"5f".repeat(20)}`,
              depositSIPAFactoryImplementation: `0x${"5e".repeat(20)}`,
            },
          },
        },
      },
    ],
  },
  { portal: PORTAL },
)
const ROUTES = selectVerifiedRoutes(DEPLOYMENT.deployment, PROFILE)!
const VERIFIED = `0x${"e1".repeat(20)}` as Hex
const PLAIN = `0x${"e2".repeat(20)}` as Hex
const deadline = Math.floor(Date.now() / 1000) + 5 * 86_400
/** When the account's verified address stops taking deposits, ms. */
const END_MS = (deadline - VERIFIED_DEPOSIT_MARGIN_SECONDS) * 1000
const VALID: HeldCredential = { validUntil: deadline + 30 * 86_400 }

/**
 * The account's pooled verified address: its authorization sent, on L1 with its broadcast out, or
 * landed. A `shown` one was handed out before.
 */
const pooled = (step: "authorizing" | "publishing" | "ready", shown = false) =>
  ({
    sipaAddress: VERIFIED,
    recipientL2Address: L2,
    amountAtomic: "0",
    phase: "resolved",
    startTime: 1,
    slot: {
      day: Math.floor(Date.now() / 86_400_000),
      nonce: 1,
      deployment: sipaPoolDeployment(verifiedSipaSet(ROUTES.bridge.tuple, ROUTES)),
    },
    verified: {
      authorizations: [
        {
          operationId: "authorize",
          deadline,
          maxAmount: "1000",
          ...(step !== "authorizing" && { authorized: true }),
          ...(step === "publishing" && { log: { operationId: "log" } }),
          ...(step === "ready" && { log: { operationId: "log", landed: true } }),
        },
      ],
      ...(shown && { shownAt: 1 }),
    },
  } as unknown as SipaDeposit)
const ready = <T>(value: T): QueryState<T> => ({ status: "ready", value, refreshing: false })
const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

/** The verified rail's reads as the case sets them: a valid credential and a fill that is done. */
function verifiedRail() {
  const credential = memoryStore<QueryState<HeldCredential | null>>(ready(VALID))
  const run = memoryStore<VerifiedFillRun | undefined>({ since: 0, state: "done" })
  const requested = memoryStore<number | undefined>(undefined)
  const request = vi.fn(() => requested.set((requested.get() ?? 0) + 1))
  const wallClock = memoryStore(Date.now())
  const depositAddress = vi.fn(
    async (): Promise<DepositAddress | null> => ({
      address: VERIFIED,
      name: "alice",
      source: "pool",
    }),
  )
  const verified: DepositScreenVerified = {
    addresses: { depositAddress },
    deployment: memoryStore(ready(DEPLOYMENT)).readonly,
    profile: PROFILE,
    credential: credential.readonly,
    standing: selectCredential,
    fill: {
      since: derived([requested], (at) => at ?? 0),
      request,
      run: run.readonly,
    },
    operations: memoryStore<RecordSet<OperationRecord>>({
      records: [],
      loaded: true,
      failed: false,
    }).readonly,
    paid: memoryStore<ReadonlySet<string>>(new Set()).readonly,
    wallClock: wallClock.readonly,
  }
  return { verified, credential, run, request, wallClock, depositAddress }
}

/** A main rail whose pool holds PLAIN. */
const plainPool = () => ({
  depositAddress: vi.fn(
    async (): Promise<DepositAddress> => ({ address: PLAIN, name: "alice", source: "pool" }),
  ),
})

/** The screen of a settled account "alice" on DAI, over `records`. */
function screen(
  rail: ReturnType<typeof verifiedRail>,
  options: { records?: SipaDeposit[]; addresses?: ReturnType<typeof plainPool> } = {},
) {
  const records = memoryStore<{ records: readonly SipaDeposit[] }>({
    records: options.records ?? [],
  })
  const now = memoryStore(Date.now())
  /** Each quote the screen asked for: the token, the intent and the rail. */
  const quoted: [Address, SipaIntentName, DepositQuoteRail | undefined][] = []
  const quote = testQuery()<
    [Address, SipaIntentName, DepositQuoteRail | undefined],
    DepositDisplayFacts
  >("depositQuote", { load: () => new Promise(() => {}), stale: 0 })
  const flow = openDepositScreenFlow(
    {
      l1Wallet: {
        view: memoryStore<L1WalletView>({
          account: null,
          accounts: [],
          chainId: null,
          walletName: null,
          connecting: false,
          pickerOpen: false,
        }).readonly,
      },
      platform: testPlatform(),
      clock: { now: () => now.get(), seconds: now.readonly },
      initial: depositScreenStart(undefined, { picking: "closed", token: DAI, now: 0 }),
      records: records.readonly,
      owed: memoryStore(false).readonly,
      quotes: (token, intent, on) => {
        quoted.push([token, intent, on])
        return quote(token, intent, on)
      },
      target: memoryStore(undefined).readonly,
      identity: memoryStore<IdentityView>({
        value: { handle: "alice", address: L2, claimedAt: 1 },
        loaded: true,
        failed: false,
      }).readonly,
      registrations: {
        view: memoryStore<RecordSet<PendingRegistrationRecord>>({
          records: [
            {
              tag: "alice",
              l2Address: L2,
              phase: "confirmed",
              startTime: 1,
            } as PendingRegistrationRecord,
          ],
          loaded: true,
          failed: false,
        }).readonly,
      },
      sipaAddresses: options.addresses ?? plainPool(),
      verified: rail.verified,
      prover: createProver({ now: () => 0 }).state,
      holds: memoryStore<RecordSet<UnresolvedSend>>({ records: [], loaded: true, failed: false })
        .readonly,
    },
    () => ({
      bridgeMode: false,
      resume: () => {},
      clearStart: () => {},
      watching: false,
      decimals: { coin: 18, settlement: 18 },
      leave: () => {},
    }),
  )
  const abort = new AbortController()
  flow.start(abort.signal)
  return { flow, records, now, quoted, abort }
}

const shownAddress = (flow: DepositScreenFlow) => flow.handOut.state.get().address?.address

describe("the deposit screen's rail", () => {
  it("hands out the verified address once it is ready, and a plain one without a credential", async () => {
    const rail = verifiedRail()
    const addresses = plainPool()
    const preparing = screen(rail, { addresses, records: [pooled("authorizing")] })
    preparing.flow.coin("DAI")
    await settled()
    expect(preparing.flow.state.get().sheet).toEqual({ kind: "address" })
    expect(shownAddress(preparing.flow)).toBeUndefined()

    preparing.records.set({ records: [pooled("ready")] })
    await vi.waitFor(() => expect(shownAddress(preparing.flow)).toBe(VERIFIED))
    expect(addresses.depositAddress).not.toHaveBeenCalled()

    const unverified = verifiedRail()
    unverified.credential.set(ready(null))
    const none = screen(unverified)
    none.flow.coin("DAI")
    await vi.waitFor(() => expect(shownAddress(none.flow)).toBe(PLAIN))
  })

  /** A screen whose open read a plain address before the user verified, and the `issue` that lands. */
  const verifying = async () => {
    const rail = verifiedRail()
    rail.credential.set(ready(null))
    const opened = screen(rail)
    await vi.waitFor(() => expect(shownAddress(opened.flow)).toBe(PLAIN))
    const issue = () => {
      rail.credential.set({ ...ready(null), refreshing: true })
      rail.run.set({ since: 0, state: "running" })
      rail.credential.set(ready(VALID))
    }
    return { ...opened, issue }
  }

  it.each([undefined, "address", "fund"] as const)(
    "moves to the verified limit and its wait as soon as the user verifies, with sheet %s open",
    async (kind) => {
      const { flow, records, quoted, issue } = await verifying()
      if (kind) flow.open({ kind })

      issue()

      expect(shownAddress(flow)).toBeUndefined()
      expect(flow.rail.get()).toEqual({ kind: "verified", ready: { kind: "authorizing" } })
      expect(flow.state.get().sheet).toEqual(kind && { kind: "address" })
      flow.quote()
      expect(quoted.at(-1)).toEqual([DAI.address, "deposit", "verified"])

      records.set({ records: [pooled("ready")] })
      await vi.waitFor(() => expect(shownAddress(flow)).toBe(VERIFIED))
      await vi.waitFor(() => expect(flow.state.get().sheet).toEqual(kind && { kind }))
    },
  )

  it("shows a ready verified address at once in place of a copied plain one", async () => {
    const { flow, records, issue } = await verifying()
    flow.coin("DAI")
    flow.copied()
    records.set({ records: [pooled("ready")] })

    issue()

    await vi.waitFor(() => expect(shownAddress(flow)).toBe(VERIFIED))
    expect(flow.state.get()).toMatchObject({
      sheet: { kind: "address" },
      copied: false,
      awaiting: false,
    })
  })

  it("keeps a plain address whose send may still land", async () => {
    const { flow, issue } = await verifying()
    flow.held({ id: "send", address: PLAIN, at: 1 })

    issue()
    await settled()

    expect(shownAddress(flow)).toBe(PLAIN)
  })

  it("hands out a plain address once a fill ends with nothing under a credential up for renewal", async () => {
    const rail = verifiedRail()
    rail.credential.set(ready({ validUntil: Math.floor(Date.now() / 1000) + 86_400 }))
    rail.run.set({ since: 0, state: "running" })
    const { flow } = screen(rail)
    flow.coin("DAI")
    await settled()
    expect(flow.state.get().sheet).toEqual({ kind: "address" })
    expect(shownAddress(flow)).toBeUndefined()

    rail.run.set({ since: 0, state: "done" })

    await vi.waitFor(() => expect(shownAddress(flow)).toBe(PLAIN))
  })

  /** The verified address handed out this session, then paid. */
  const spent = { ...pooled("ready", true), sipaAddress: PLAIN, amountAtomic: "1" } as SipaDeposit

  it("requests another verified address once the user asks, not on the open's pool read, and hands it out", async () => {
    const rail = verifiedRail()
    const addresses = plainPool()
    const { flow, records } = screen(rail, { addresses, records: [spent] })
    await settled()
    expect(rail.request).not.toHaveBeenCalled()

    const taps = [flow.handOut.handOut(), flow.handOut.handOut()]
    expect(rail.request).toHaveBeenCalledOnce()
    expect(flow.rail.get()).toEqual({ kind: "verified", ready: { kind: "authorizing" } })

    records.set({ records: [spent, pooled("ready")] })
    await expect(Promise.all(taps)).resolves.toEqual([true, true])
    expect(shownAddress(flow)).toBe(VERIFIED)
    expect(addresses.depositAddress).not.toHaveBeenCalled()
  })

  it("requests an address for a tap made while the credential was unread", async () => {
    const rail = verifiedRail()
    rail.credential.set({ status: "pending", refreshing: false })
    const { flow } = screen(rail, { records: [spent] })
    void flow.handOut.handOut()
    expect(rail.request).not.toHaveBeenCalled()

    rail.credential.set(ready(VALID))

    expect(rail.request).toHaveBeenCalledOnce()
  })

  it("keeps a tap waiting while its verified address cannot be prepared, then hands it out on the retry", async () => {
    const rail = verifiedRail()
    const addresses = plainPool()
    const { flow, records } = screen(rail, { addresses, records: [spent] })
    flow.coin("DAI")
    const tapped = flow.handOut.handOut()
    rail.run.set({ since: 1, state: "failed" })
    await settled()
    expect(flow.handOut.state.get().failed).toBe(false)
    expect(flow.state.get().sheet).toEqual({ kind: "address" })
    expect(shownAddress(flow)).toBeUndefined()

    records.set({ records: [spent, pooled("ready")] })
    await expect(tapped).resolves.toBe(true)
    expect(shownAddress(flow)).toBe(VERIFIED)
    expect(rail.request).toHaveBeenCalledOnce()
    expect(addresses.depositAddress).not.toHaveBeenCalled()
  })

  it("hands out nothing while the credential is unread, then the verified address over the plain pool's", async () => {
    const rail = verifiedRail()
    rail.credential.set({ status: "pending", refreshing: false })
    const addresses = plainPool()
    const { flow } = screen(rail, { addresses, records: [pooled("ready")] })
    flow.coin("DAI")
    await settled()
    expect(shownAddress(flow)).toBeUndefined()
    expect(addresses.depositAddress).not.toHaveBeenCalled()

    rail.credential.set(ready(VALID))

    await vi.waitFor(() => expect(shownAddress(flow)).toBe(VERIFIED))
    expect(addresses.depositAddress).not.toHaveBeenCalled()
  })

  it("waits while a credential just issued is read again over none, then hands out the verified address", async () => {
    const rail = verifiedRail()
    rail.credential.set({ status: "ready", value: null, refreshing: true })
    const addresses = plainPool()
    const { flow } = screen(rail, { addresses, records: [pooled("ready")] })
    flow.coin("DAI")
    await settled()
    expect(flow.rail.get()).toEqual({ kind: "unknown" })
    expect(addresses.depositAddress).not.toHaveBeenCalled()

    rail.credential.set(ready(VALID))

    await vi.waitFor(() => expect(shownAddress(flow)).toBe(VERIFIED))
    expect(addresses.depositAddress).not.toHaveBeenCalled()
  })

  it("settles a tap's hand-out with the verified address once it is ready, and with nothing once the screen goes", async () => {
    const rail = verifiedRail()
    const { flow, records } = screen(rail, { records: [pooled("authorizing")] })
    const tapped = flow.handOut.handOut()
    records.set({ records: [pooled("ready")] })
    await expect(tapped).resolves.toBe(true)
    expect(shownAddress(flow)).toBe(VERIFIED)

    const gone = screen(verifiedRail(), { records: [pooled("authorizing")] })
    const left = gone.flow.handOut.handOut()
    gone.abort.abort()
    await expect(left).resolves.toBe(false)
  })

  it("settles a tap during the open's pool read with the verified address once it is ready", async () => {
    let refuse!: (e: unknown) => void
    const addresses = {
      depositAddress: vi.fn(() => new Promise<DepositAddress>((_, reject) => (refuse = reject))),
    }
    const rail = verifiedRail()
    rail.credential.set(ready(null))
    const { flow, records } = screen(rail, { addresses })
    expect(flow.handOut.state.get().running).toBeDefined()
    records.set({ records: [pooled("authorizing")] })
    rail.credential.set(ready(VALID))
    const tapped = flow.handOut.handOut()
    // The plain pool is empty.
    refuse(new WalletError("deposit.addressesPublishing"))
    await settled()

    records.set({ records: [pooled("ready")] })

    await vi.waitFor(() => expect(shownAddress(flow)).toBe(VERIFIED))
    await expect(tapped).resolves.toBe(true)
  })

  it("quotes a shown verified address in the coin sent, on its own rail", async () => {
    const { flow, quoted } = screen(verifiedRail(), { records: [pooled("ready")] })
    flow.coin("DAI")
    await vi.waitFor(() => expect(shownAddress(flow)).toBe(VERIFIED))

    flow.quote()

    expect(quoted.at(-1)).toEqual([DAI.address, "deposit", "verified"])
  })

  it("hands out a plain address on a coin the verified address does not take, in place of the shown one", async () => {
    const rail = verifiedRail()
    const addresses = plainPool()
    const { flow, quoted } = screen(rail, { addresses, records: [pooled("ready")] })
    flow.coin("DAI")
    await vi.waitFor(() => expect(shownAddress(flow)).toBe(VERIFIED))

    flow.pickToken(USDC)

    await vi.waitFor(() => expect(shownAddress(flow)).toBe(PLAIN))
    expect(flow.rail.get()).toEqual({ kind: "plain" })
    flow.quote()
    expect(quoted.at(-1)).toEqual([DAI.address, "deposit", "plain"])
  })

  it("hands out a plain address when the open's pool read lands a verified one after another coin was picked", async () => {
    const rail = verifiedRail()
    const { flow } = screen(rail, { records: [pooled("ready")] })
    expect(flow.handOut.state.get().running).toBeDefined()
    flow.pickToken(USDC)
    flow.coin("USDC")

    await vi.waitFor(() => expect(shownAddress(flow)).toBe(PLAIN))
    expect(rail.depositAddress).toHaveBeenCalledOnce()
    expect(flow.state.get().sheet).toEqual({ kind: "address" })
  })

  it("funds a shown verified address while a broadcast of its authorization is publishing", async () => {
    const { flow } = screen(verifiedRail(), { records: [pooled("publishing", true)] })
    flow.coin("DAI")
    await vi.waitFor(() => expect(shownAddress(flow)).toBe(VERIFIED))

    flow.open({ kind: "fund" })

    expect(flow.state.get().sheet).toEqual({ kind: "fund" })
  })

  it.each(["fund", "bridge"] as const)(
    "opens no %s sheet over a shown verified address once it stops taking deposits",
    async (kind) => {
      const { flow, now } = screen(verifiedRail(), { records: [pooled("ready")] })
      flow.coin("DAI")
      await vi.waitFor(() => expect(shownAddress(flow)).toBe(VERIFIED))
      flow.open({ kind })
      expect(flow.state.get().sheet).toEqual({ kind })
      flow.coin("DAI")

      now.set(END_MS)
      flow.open({ kind })

      expect(flow.state.get().sheet).toEqual({ kind: "address" })
      expect(shownAddress(flow)).toBe(VERIFIED)
    },
  )

  it("hands out the next address over a shown verified one only once it stops taking deposits", async () => {
    const rail = verifiedRail()
    const { flow, now } = screen(rail, { records: [pooled("ready", true)] })
    flow.coin("DAI")
    await vi.waitFor(() => expect(shownAddress(flow)).toBe(VERIFIED))
    flow.nextAddress()
    await settled()
    expect(shownAddress(flow)).toBe(VERIFIED)

    now.set(END_MS)
    rail.wallClock.set(END_MS)
    flow.nextAddress()

    expect(shownAddress(flow)).toBeUndefined()
    expect(rail.request).toHaveBeenCalledOnce()
    expect(flow.state.get().sheet).toEqual({ kind: "address" })
  })
})
