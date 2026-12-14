/** Guards: only a one-key account whose reads allow it starts an add, and a pending one stays. */
import { act } from "react"
import type { Root } from "react-dom/client"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { setIdentity } from "../../support/identity"

vi.mock("@obsidion/web-ds", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/web-ds")>()),
  GradientText: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
  Icon: () => null,
  PrimaryGradientButton: (p: {
    title: string
    onClick?: () => void
    isDisabled?: boolean
    isLoading?: boolean
    testId?: string
  }) => (
    <button
      disabled={p.isDisabled || p.isLoading}
      onClick={p.onClick}
      data-testid={p.testId}
      children={p.title}
    />
  ),
}))

const MAC_CHROME_UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36"
/** What this page reads of the browser: the extension on `create`, the kept wrapper, the device. */
const page = vi.hoisted(() => ({
  extension: "none" as string,
  kept: undefined as unknown,
  posture: "laptop" as string,
  userAgent: "",
}))
vi.mock("@obsidion/passkey-web", async (importOriginal) => {
  const original = await importOriginal<typeof import("@obsidion/passkey-web")>()
  return {
    ...original,
    passkeyExtensionFor: () => page.extension,
    keptPasskeyApiFor: () => page.kept,
    currentDevicePosture: () => page.posture,
    currentUserAgentInfoSync: () => original.parseUserAgent({ userAgent: page.userAgent }),
  }
})

const h = vi.hoisted(() => ({
  readAuthKeysCounted: vi.fn(),
  resolveOxideIdentity: vi.fn(),
  sessionKeys: vi.fn(),
  probePhoneReach: vi.fn(),
  addInputs: [] as unknown[],
  refresh: vi.fn(),
  deps: undefined as unknown,
  flowDeps: undefined as unknown,
  facts: undefined as unknown,
  /** Whether the host last asked for the chain's read. */
  factsActive: false,
  factsRefresh: vi.fn(),
  depsFailures: 0,
  depsBuilt: 0,
  accountFailures: 0,
  accountBuilds: 0,
  identity: null as { address: string; handle?: string } | null,
  authenticators: {} as Record<string, AuthenticatorRecord | undefined>,
  obsidionWallet: {},
}))
vi.mock("@obsidion/front-core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@obsidion/front-core")>()),
  createOxideL1Reader: () => ({ readAuthKeysCounted: h.readAuthKeysCounted }),
}))
vi.mock("../../../src/config/oxideTuple", () => ({ l1PublicClient: () => ({}) }))
vi.mock("../../../src/platform/auth/WebPasskeyIdentityMap", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../src/platform/auth/WebPasskeyIdentityMap")>()),
  authenticatorFor: (_map: string | null, pubkeyHex: string) => h.authenticators[pubkeyHex],
}))
const fakeAuth = () => ({ sessionKeys: h.sessionKeys, probePhoneReach: h.probePhoneReach })
/** The session's backup deps: the add's record their input, and the flow's fail `depsFailures` times first. */
const backupPasskeyDeps = {
  add: async (input: unknown) => {
    h.addInputs.push(input)
    return h.deps
  },
  flow: async () => {
    h.depsBuilt++
    if (h.depsFailures > 0) {
      h.depsFailures--
      throw new Error("locked")
    }
    return h.flowDeps
  },
}
vi.mock("../../../../wallet-features/src/flows/backupPasskey/useBackupEntryFacts", () => ({
  useBackupEntryFacts: (_session: unknown, active: boolean) => {
    h.factsActive = active
    return { facts: h.facts, refresh: h.factsRefresh }
  },
}))

import {
  credentialIdToMetadata,
  fasterOffers,
  loadRecords,
  memoryBackend,
  memoryStore,
  service,
  WalletError,
  type AllowanceSnapshot,
  type BackupAddRelease,
  type BackupRotations,
  type MemoryBackend,
  type QueryState,
  type ReadonlyStore,
  type Store,
  type RegistrationPending,
} from "@obsidion/front-core"
import { RotationRouteNotLiveError } from "@obsidion/sdk"
import unreadableCopy from "@obsidion/wallet-features/backupPasskey/screens/UnreadableScreen/UnreadableScreen.copy"
import {
  WebPasskeyIdentityMap,
  type AuthenticatorRecord,
} from "../../../src/platform/auth/WebPasskeyIdentityMap"
import { seedDeviceKeys, testCore, pageRoot } from "../../support/page"
import {
  OWNER,
  createdRecord,
  makeBackupAddDeps,
  makeFlowDeps,
  paid,
  sent,
  signedRecord,
  testRotations,
  word,
  type SeededRotations,
} from "../../support/backupAdd"
import { testQuery } from "../../support/query"
import { openTestSession } from "../../support/session"
import { testQuery } from "../../support/query"
import { rotationWork } from "../../../../wallet-features/test/flows/backupPasskey/rotationWork"
import { later } from "../../../../front-core/test/engine/taskTable"
import { holdCopy } from "@obsidion/wallet-features/backupPasskey/backupPasskeyCopy"
import introCopy from "@obsidion/wallet-features/backupPasskey/screens/IntroScreen/IntroScreen.copy"
import keysCopy from "@obsidion/wallet-features/backupPasskey/screens/KeysScreen/KeysScreen.copy"
import { fmt } from "../../../src/lib/fmt"
const { PasskeysModal } = await import("../../../src/ui/backupPasskey/PasskeysModal")
const { PasskeysSheet } = await import("../../../src/ui/backupPasskey/PasskeysSheet/PasskeysSheet")

const BOOTSTRAP = `0x${"b0".repeat(20)}` as const
const L2_ADDRESS = `0x${"12".repeat(32)}`
const GENERATIONS = { kind: "generations" }
const SWEEP = { index: "1", blockNumber: 90, blockHash: word(0x90), credited: "1400" }
type Key = { qx: `0x${string}`; qy: `0x${string}` }
const key = (fill: number): Key => ({
  qx: `0x${fill.toString(16).padStart(2, "0").repeat(32)}`,
  qy: `0x${(fill + 1).toString(16).padStart(2, "0").repeat(32)}`,
})
const providerFor = (k: Key) => ({
  getPubkeys: async () => [Buffer.from(k.qx.slice(2), "hex"), Buffer.from(k.qy.slice(2), "hex")],
})
const ROOT_KEY = key(0x10)
const ROOT_METADATA = credentialIdToMetadata("root-credential-id-000001")
const ready = {
  status: "ready",
  read: {},
  state: { kind: "available", available: 10 },
  refreshing: false,
}
/** The session's sponsored allowance, as each test sets it. */
const allowance = memoryStore<AllowanceSnapshot>({ status: "loading" })
const setAllowance = (snapshot: object) => allowance.set(snapshot as AllowanceSnapshot)
const DAI = 10n ** 18n
const FACTS = {
  routeLive: true,
  balance: 10n * DAI,
  fundingAmount: 2n * DAI,
  credited: (14n * DAI) / 10n,
  chunk: { kind: "fits" },
  fits: () => true,
  plan: true,
  moves: 2,
  savingsMoving: false,
  withdrawalInFlight: false,
  links: 0,
  historicBalance: false,
}

let root: Root
let container: HTMLDivElement
const onClose = vi.fn()
const onAction = vi.fn()

const flush = async (rounds = 1) => {
  for (let i = 0; i < rounds; i++) await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
}

async function mount(node = <PasskeysModal onClose={onClose} onAction={onAction} />) {
  container = document.createElement("div")
  document.body.appendChild(container)
  root = pageRoot(container)
  unlock.ready(UNLOCKED)
  await act(async () => {
    root.render(node)
  })
  await flush(2)
}

const text = () => container.textContent ?? ""
const byTestId = (id: string) => container.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)
/** A1's button. */
const start = () => byTestId("backup-start")
/** A2's button. */
const proceed = () => byTestId("backup-continue")
/** A3's button, which creates the backup. */
const save = () => byTestId("backup-add")
/** A3's dropdown of where the backup lives. */
const place = () => byTestId("backup-place-choice")
/** The option the dropdown holds, read from its open list. */
const placeChosen = async () => {
  await act(async () => place()!.click())
  const chosen = container.querySelector('[role="option"][aria-selected="true"]')
  await act(async () => place()!.click())
  return chosen?.getAttribute("data-testid")?.replace("backup-place-option-", "")
}
/** A saved attempt's step tracker. */
/** A tracked step, or step 2's approval, which names its step above the hero instead. */
const panel = () => container.querySelector('[aria-current="step"], [data-testid="backup-approve"]')
const approveButton = () => byTestId("backup-approve")
/** The modal's own key list, which A1 replaces. */
const rename = () => byTestId("passkey-rename")

/** A1, then A2, then A3 where the device has a picker. */
async function walkTo(screen: "intro" | "place") {
  await act(async () => start()!.click())
  if (screen === "place") await act(async () => proceed()!.click())
}

const keysOf = (count: number) => ({
  entries: Array.from({ length: count }, (_, i) => ({
    key: i === 0 ? ROOT_KEY : key(0x20 + i),
    metadata: ROOT_METADATA,
  })),
  authKeyCount: count,
})
/** The session passkey's record on this device: one that may sync unless `oneDevice`. */
async function recordPasskey(oneDevice: boolean) {
  await new WebPasskeyIdentityMap(testCore().database, "localhost", () => Date.now()).upsert({
    credentialId: "cred",
    l2Address: L2_ADDRESS,
    pubkey: "ab".repeat(64),
    isMskRoot: true,
    backupEligible: !oneDevice,
  })
  await seedDeviceKeys({ credentialId: "cred" })
}
/** The `key` hero's mark; the `warning` hero draws an icon alone. */
const keyHero = () => container.querySelector(".zkm-sheet-shell__key")
/** A1's key rows, and those marked added. */
const rows = () => container.querySelectorAll(".zkm-key-status-row")
const added = () => container.querySelectorAll(".zkm-key-status-row__added")
const protection = () =>
  container.querySelector('[data-testid="account-protection"]')?.getAttribute("data-level")

function listKeys(count: number) {
  h.readAuthKeysCounted.mockResolvedValue(keysOf(count))
}

/** The next key read, landed when the test says. */
function holdRead() {
  let land: (count: number) => void = () => {}
  h.readAuthKeysCounted.mockReturnValueOnce(
    new Promise((resolve) => (land = (count) => resolve(keysOf(count)))),
  )
  return async (count: number) => {
    await act(async () => land(count))
    await flush(2)
  }
}

async function reopen() {
  await act(async () => root.unmount())
  container.remove()
  await mount()
}

const keysRetry = () => byTestId("backup-keys-retry")
/** The read is out: neither the keys nor the failed read's sheet show. */
const readOut = () => !start() && !keysRetry() && rows().length === 0

let backend: MemoryBackend
let rotations: SeededRotations
let rail: Store<QueryState<RegistrationPending | false>>
/** The release read for the add's funding; read at once unless a test holds it. */
let release: Store<QueryState<BackupAddRelease>>
/** How often the host opened the release read. */
let releaseReads = 0
let releaseEntry: ReadonlyStore<QueryState<BackupAddRelease>> & { refresh: () => void }
let session: ReturnType<typeof openTestSession>
/** Each test's rotations Task, ended after it. */
const ends: (() => void)[] = []

/**
 * The session's rotations part over `store`, as the session builds it for the signed-in account,
 * its flow's dependencies built by the session's backup deps.
 */
/** What the account's unlock gives: the same each time, so opening it again rebuilds nothing. */
const UNLOCKED = {}
/** Opens the account's unlock: `mount` does, so a test sets `accountFailures` first. */
let unlock: ReturnType<typeof later<object>>
function rotationsOver(store: BackupRotations) {
  unlock = later<object>("unlock")
  // As the session's: built once its inputs are, failing `accountFailures` times first, and a
  // failed one waits for Try again.
  const account = service("account", { from: [unlock.service], retry: "manual" }, async () => {
    h.accountBuilds++
    if (h.accountFailures > 0) {
      h.accountFailures--
      throw new WalletError("account.unlockFailed")
    }
    return UNLOCKED
  })
  const work = rotationWork(store, {} as never, { address: L2_ADDRESS, account })
  work.flow.mockImplementation(backupPasskeyDeps.flow as never)
  ends.push(work.end, () => account.close())
  return work.work
}
/** A minute to land and a 10 minute release, or three minutes with Faster's tip. */
const RELEASE: BackupAddRelease = {
  landingSeconds: 60,
  standardEtaSeconds: 600,
  tippedEtaSeconds: 180,
  l1SlotSeconds: 12,
}
/** The sponsored-rail query's answer. */
const answer = (value: RegistrationPending | false) =>
  ({ status: "ready", value, refreshing: false } as const)
const chain = () => ({
  wallet: h.obsidionWallet,
  contractService: {},
  oxideGenerations: async () => GENERATIONS as never,
  keyReads: {
    resolveOxideIdentity: h.resolveOxideIdentity,
    deriveBootstrapKey: () => ({ address: BOOTSTRAP }),
  },
  // No faster quote answers, so the add offers no Faster.
  fasterOffer: fasterOffers(
    testQuery(),
    {},
    () => Promise.reject(new Error("no quote")),
    () => Date.now(),
  ),
})

beforeEach(async () => {
  backend = memoryBackend()
  rotations = testRotations(backend)
  rail = memoryStore<QueryState<RegistrationPending | false>>(answer(false))
  releaseReads = 0
  release = memoryStore<QueryState<BackupAddRelease>>({
    status: "ready",
    value: RELEASE,
    refreshing: false,
  })
  releaseEntry = { ...release.readonly, refresh: vi.fn() }
  session = openTestSession({
    auth: fakeAuth(),
    ...chain(),
    backupRotations: rotations,
    backupRotation: rotationsOver(rotations),
    railPending: rail.readonly,
    sponsoredAllowance: { snapshot: allowance.readonly, refresh: h.refresh },
    backupAddRelease: () => {
      releaseReads++
      return releaseEntry
    },
    backupPasskeyDeps,
    // The add offers no faster funding: its quote fails.
    fasterOffer: fasterOffers(
      testQuery(),
      () => Promise.reject(new Error("no quote")),
      () => Date.now(),
    ),
  })
  localStorage.clear()
  page.extension = "none"
  page.kept = undefined
  page.posture = "laptop"
  page.userAgent = MAC_CHROME_UA
  h.probePhoneReach.mockReset()
  h.probePhoneReach.mockResolvedValue("ok")
  h.addInputs.length = 0
  h.authenticators = {}
  await setIdentity({ address: L2_ADDRESS, handle: "brave-otter-42" })
  h.sessionKeys.mockResolvedValue({ secretKey: {}, authProvider: providerFor(ROOT_KEY) })
  h.depsFailures = 0
  h.depsBuilt = 0
  h.accountFailures = 0
  h.accountBuilds = 0
  setAllowance(ready)
  h.facts = FACTS
  h.factsRefresh.mockReset()
  h.resolveOxideIdentity.mockResolvedValue({
    kind: "verified",
    identity: { account: OWNER, nameHash: "0x", generations: [] },
  })
  listKeys(1)
  h.deps = makeBackupAddDeps({
    store: rotations,
    seal: async () => new Uint8Array(62).fill(1),
  }).deps
  h.flowDeps = makeFlowDeps({ store: rotations }).deps
})

afterEach(async () => {
  for (const end of ends.splice(0)) end()
  await act(async () => root.unmount())
  container.remove()
  vi.clearAllMocks()
})

describe("the Passkeys modal's start screens", () => {
  it("lists a one-device key at poor protection, with no empty backup row, and walks A1, A2 and A3 to the add", async () => {
    await recordPasskey(true)
    await mount()
    expect(text()).toContain(keysCopy.current)
    expect(protection()).toBe("poor")
    expect(rows()).toHaveLength(1)
    expect(added()).toHaveLength(1)
    expect(keyHero()).toBeNull()
    expect(rename()).toBeNull()
    await walkTo("place")
    expect(await placeChosen()).toBe("phone")
    await act(async () => place()!.click())
    await act(async () => byTestId("backup-place-option-key")!.click())
    await act(async () => save()!.click())
    await flush(2)
    expect(h.addInputs).toMatchObject([{ choice: "key" }])
  })

  it("lists a synced key at good protection, and still offers the add", async () => {
    await recordPasskey(false)
    await mount()
    expect(protection()).toBe("good")
    expect(rows()).toHaveLength(1)
    expect(added()).toHaveLength(1)
    expect(keyHero()).toBeNull()
    await walkTo("intro")
    expect(proceed()).not.toBeNull()
  })

  it("goes back from A2 to the key list", async () => {
    await recordPasskey(false)
    await mount()
    await walkTo("intro")
    await act(async () => byTestId("backup-back")!.click())
    expect(proceed()).toBeNull()
    expect(start()).not.toBeNull()
  })

  it("reads the add's cost and time only once A1's Add is tapped", async () => {
    await mount()
    expect(h.factsActive).toBe(false)
    expect(releaseReads).toBe(0)
    await walkTo("intro")
    expect(h.factsActive).toBe(true)
    expect(releaseReads).toBeGreaterThan(0)
    await act(async () => byTestId("backup-back")!.click())
    expect(h.factsActive).toBe(false)
  })

  it("holds Add loading until the cost and time are read, then opens A2 with both", async () => {
    const quote = { total: (7n * DAI) / 10n, fixed: DAI / 2n, network: DAI / 5n }
    h.facts = { ...FACTS, fundingAmount: (21n * DAI) / 10n, quote }
    release.set({ status: "pending", refreshing: false })
    await mount()
    await walkTo("intro")
    expect(start()?.disabled).toBe(true)
    expect(proceed()).toBeNull()
    await act(async () => release.set({ status: "ready", value: RELEASE, refreshing: false }))
    expect(proceed()).not.toBeNull()
    expect(text()).toContain(fmt(introCopy.costValue, { amount: "$0.70" }))
    expect(text()).not.toContain(holdCopy.label)
    // A minute to land, a 10 minute release, then a minute of relayer pickups and the sweep's settle.
    expect(text()).toContain(fmt(introCopy.timeValue, { minutes: 12 }))
  })

  it("takes a failed time read to the add's own read failure, whose Try again reads it again", async () => {
    release.set({ status: "failed", error: new Error("rpc"), refreshing: false })
    await mount()
    await walkTo("intro")
    expect(proceed()).toBeNull()
    await act(async () => byTestId("backup-entry-retry")!.click())
    expect(h.factsRefresh).toHaveBeenCalled()
    expect(releaseEntry.refresh).toHaveBeenCalled()
    // A wait counted from now goes stale once its refresh fails.
    await act(async () =>
      release.set({ status: "ready", value: RELEASE, refreshing: false, error: new Error("rpc") }),
    )
    expect(proceed()).toBeNull()
    expect(byTestId("backup-entry-retry")).not.toBeNull()
  })

  it("starts the add from A2 on a phone, which has no picker", async () => {
    page.posture = "phone"
    await mount()
    await walkTo("intro")
    await act(async () => proceed()!.click())
    await flush(2)
    expect(h.addInputs).toHaveLength(1)
    expect(h.addInputs[0]).not.toHaveProperty("choice")
  })

  it("holds the picker while the add runs, and closing the sheet ends the creation", async () => {
    const seen: { signal?: AbortSignal } = {}
    h.deps = makeBackupAddDeps({
      store: rotations,
      driver: (_, options) => {
        seen.signal = options.signal
        return new Promise(() => {})
      },
    }).deps
    await mount()
    await walkTo("place")
    await act(async () => save()!.click())
    await flush(2)
    expect(place()?.disabled).toBe(true)
    expect(save()?.disabled).toBe(true)
    expect(seen.signal?.aborted).toBe(false)
    await act(async () => root.unmount())
    container.remove()
    expect(seen.signal?.aborted).toBe(true)
    await mount()
  })
})

describe("the add's tap and check events", () => {
  /** The add's events sent since the spy was set, as `[event, props]`. */
  const addEvents = (spy: { mock: { calls: unknown[][] } }) =>
    spy.mock.calls.filter(([event]) => String(event).startsWith("backup_add_"))
  const spyEvents = () => vi.spyOn(session.page.platform.telemetry, "event")

  it("reports every tap of Add at once, with nothing about the add, a sheet closed while it loads included", async () => {
    release.set({ status: "pending", refreshing: false })
    await mount()
    const spy = spyEvents()
    await walkTo("intro")
    expect(start()?.disabled).toBe(true)
    await act(async () => root.unmount())
    container.remove()
    expect(addEvents(spy)).toEqual([["backup_add_tapped", {}]])
    await mount()
  })

  it("reports a ready add as Before you start's Continue is tapped, and none when it is left", async () => {
    h.facts = { ...FACTS, links: 1 }
    await mount()
    const spy = spyEvents()
    await walkTo("intro")
    expect(addEvents(spy)).toEqual([["backup_add_tapped", {}]])
    await act(async () => byTestId("backup-back")!.click())
    expect(addEvents(spy)).toEqual([["backup_add_tapped", {}]])
    await walkTo("place")
    expect(addEvents(spy)).toEqual([
      ["backup_add_tapped", {}],
      ["backup_add_tapped", {}],
      ["backup_add_checked", { entry: "ready", links: "1" }],
    ])
  })

  it("sends a ready add's check before the intro's answer on Continue's tap", async () => {
    await mount()
    const spy = spyEvents()
    await walkTo("place")
    expect(
      spy.mock.calls
        .map(([event]) => event)
        .filter((event) => event === "backup_add_checked" || event === "backup_intro_answered"),
    ).toEqual(["backup_add_checked", "backup_intro_answered"])
  })

  it("reports a tap's check once, however often Continue is tapped after it", async () => {
    page.posture = "phone"
    h.deps = makeBackupAddDeps({
      store: rotations,
      driver: async () => {
        throw new DOMException("Dismissed", "NotAllowedError")
      },
    }).deps
    await mount()
    const spy = spyEvents()
    await walkTo("intro")
    for (let i = 0; i < 2; i++) {
      await act(async () => proceed()!.click())
      await flush(3)
      await act(async () => byTestId("backup-failed-back")!.click())
    }
    expect(addEvents(spy)).toEqual([
      ["backup_add_tapped", {}],
      ["backup_add_checked", { entry: "ready", links: "0" }],
    ])
  })

  it.each<[string, () => void, Record<string, string>]>([
    [
      "a few things first",
      () => (h.facts = { ...FACTS, balance: DAI, withdrawalInFlight: true }),
      { entry: "blocked", block: "withdrawal", blocks: "2" },
    ],
    [
      "a short balance",
      () => (h.facts = { ...FACTS, balance: DAI }),
      { entry: "low_balance", block: "balance", blocks: "1" },
    ],
    [
      "the first passkey",
      () =>
        h.sessionKeys.mockResolvedValue({ secretKey: {}, authProvider: providerFor(key(0x40)) }),
      { entry: "first_passkey", block: "first_passkey", blocks: "1" },
    ],
    [
      "no route",
      () => (h.facts = { ...FACTS, routeLive: false, quote: undefined }),
      { entry: "unavailable", block: "route", blocks: "1" },
    ],
    ["a failed read", () => (h.facts = "unreadable"), { entry: "unreadable" }],
    [
      "a failed time read",
      () => release.set({ status: "failed", error: new Error("rpc"), refreshing: false }),
      { entry: "unreadable" },
    ],
  ])("reports what holds the add as %s's sheet opens", async (_, hold, checked) => {
    hold()
    await mount()
    const spy = spyEvents()
    await walkTo("intro")
    await flush(2)
    expect(addEvents(spy)).toEqual([
      ["backup_add_tapped", {}],
      ["backup_add_checked", checked],
    ])
  })
})

describe("the Passkeys modal's add entry", () => {
  it("lists both keys of a two-key account with no add", async () => {
    listKeys(2)
    await mount()
    expect(start()).toBeNull()
    expect(rename()).toBeNull()
    expect(added()).toHaveLength(2)
    expect(protection()).toBe("excellent")
  })

  it("sends A1's button to what holds the add instead of A2", async () => {
    // The session signs with a key the account does not list.
    h.sessionKeys.mockResolvedValue({ secretKey: {}, authProvider: providerFor(key(0x40)) })
    await mount()
    await walkTo("intro")
    expect(start()).toBeNull()
    expect(proceed()).toBeNull()
  })

  it.each([
    [
      "Unavailable",
      "backup-unavailable-close",
      () => (h.facts = { ...FACTS, routeLive: false, quote: undefined }),
    ],
    [
      "First passkey",
      "backup-first-passkey-close",
      () =>
        h.sessionKeys.mockResolvedValue({ secretKey: {}, authProvider: providerFor(key(0x40)) }),
    ],
    ["the add's read failure", "backup-entry-close", () => (h.facts = "unreadable")],
  ])("closes the sheet from %s's Close", async (_, close, hold) => {
    hold()
    await mount()
    await walkTo("intro")
    await act(async () => byTestId(close)!.click())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it("opens on an account with no subscription yet, whose first allowance covers the flow", async () => {
    // The publish, the funding and two moves.
    setAllowance({ ...ready, state: { kind: "not-subscribed", maxTx: 4, renews: true } })
    await mount()
    await walkTo("intro")
    expect(proceed()?.disabled).toBe(false)
    await act(async () => root.unmount())
    container.remove()
    setAllowance({ ...ready, state: { kind: "not-subscribed", maxTx: 3, renews: true } })
    await mount()
    await walkTo("intro")
    expect(proceed()).toBeNull()
  })

  it("waits while the sign-up registration is still reaching the rollup", async () => {
    setAllowance({ ...ready, state: { kind: "not-subscribed", maxTx: 10, renews: true } })
    rail.set(answer({ pending: "message" }))
    await mount()
    await walkTo("intro")
    expect(proceed()).toBeNull()
    await act(async () => root.unmount())
    container.remove()
    rail.set({ status: "pending", refreshing: false })
    await mount()
    // Idle until tapped, then held until the rollup answers.
    expect(start()?.disabled).toBe(false)
    await walkTo("intro")
    expect(start()?.disabled).toBe(true)
    await act(async () => rail.set(answer({ pending: "message" })))
    await flush(2)
    expect(start()).toBeNull()
    expect(proceed()).toBeNull()
  })

  it("says the add cancels the open paylinks, and counts their refunds against the allowance", async () => {
    h.facts = { ...FACTS, links: 2 }
    await mount()
    await walkTo("intro")
    expect(text()).toContain(introCopy.links.many)
    await act(async () => root.unmount())
    container.remove()
    // The publish, the funding, two refunds and two moves: one more than five uses.
    setAllowance({ ...ready, state: { kind: "available", available: 5 } })
    await mount()
    await walkTo("intro")
    expect(proceed()).toBeNull()
  })

  it("keeps A1's button idle while a read is pending, and opens a tap's add once it lands", async () => {
    setAllowance({ status: "loading" })
    await mount()
    expect(start()?.disabled).toBe(false)
    await walkTo("intro")
    expect(start()?.disabled).toBe(true)
    expect(proceed()).toBeNull()
    await act(async () => setAllowance(ready))
    await flush(2)
    expect(proceed()).not.toBeNull()
    await act(async () => root.unmount())
    container.remove()
    setAllowance({ status: "unavailable", error: new Error("rpc") })
    await mount()
    await walkTo("intro")
    expect(proceed()).toBeNull()
  })

  it("an attempt abandoned by closing the modal while its record is being written saves nothing", async () => {
    await rotations.ready
    const apply = backend.apply
    let release: () => void = () => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    let writes = 0
    backend.apply = async (ops) => {
      if (writes++ === 0) await held
      return apply(ops)
    }
    await mount()
    await walkTo("place")
    await act(async () => save()!.click())
    await flush(3)
    expect(writes).toBe(1)
    await act(async () => root.unmount())
    container.remove()
    release()
    await flush(3)
    expect(await rotations.get(OWNER)).toBeNull()
    expect(await loadRecords(rotations.view)).toEqual([])
    backend.apply = apply
    await mount()
    expect(start()?.disabled).toBe(false)
  })

  it("a closed prompt raises its sheet, whose Try again asks for the passkey again", async () => {
    let asked = 0
    h.deps = makeBackupAddDeps({
      store: rotations,
      driver: async () => {
        asked++
        throw new DOMException("Dismissed", "NotAllowedError")
      },
    }).deps
    await mount()
    await walkTo("place")
    await act(async () => save()!.click())
    await flush(3)
    expect(panel()).toBeNull()
    expect(save()).toBeNull()
    await act(async () => byTestId("backup-failed-retry")!.click())
    await flush(3)
    expect(asked).toBe(2)
    expect(h.addInputs).toMatchObject([{ choice: "phone" }, { choice: "phone" }])
    expect(await rotations.get(OWNER)).toBeNull()
  })

  it("shows a pending record even once the account lists two keys, with no new entry", async () => {
    listKeys(2)
    await rotations.put(createdRecord())
    await mount()
    await flush(2)
    expect(panel()).not.toBeNull()
    expect(start()).toBeNull()
    // The attempt's sheet stands alone, under no title or key list of the modal's.
    expect(rename()).toBeNull()
  })

  it("closes the sheet from a paid add's Close, and the add goes on", async () => {
    // The session's Operations outlive the test, so its funding's has an id of its own.
    await paid(session.operations, Date.now(), "withdraw-paid-close")
    await rotations.put(
      signedRecord({ phase: "funded", ...sent({ operationId: "withdraw-paid-close" }) }),
    )
    await mount()
    await flush(2)
    const close = container.querySelector<HTMLButtonElement>('[data-testid="backup-close"]')
    await act(async () => close!.click())
    expect(onClose).toHaveBeenCalledTimes(1)
    expect((await rotations.get(OWNER))?.phase).toBe("funded")
  })

  it("shows the pending panel when the account's keys cannot be read", async () => {
    h.readAuthKeysCounted.mockRejectedValue(new Error("rpc"))
    await rotations.put(createdRecord())
    await mount()
    await flush(2)
    // The pending attempt's screens stand in place of the key read's sheet.
    expect(text()).not.toContain(unreadableCopy.title.keys)
    expect(panel()).not.toBeNull()
    expect(start()).toBeNull()
    expect(approveButton()).not.toBeNull()
  })

  it("shows the pending panel when the account does not verify", async () => {
    h.resolveOxideIdentity.mockResolvedValue({ kind: "unverified" })
    await rotations.put(createdRecord())
    await mount()
    await flush(2)
    expect(panel()).not.toBeNull()
    expect(start()).toBeNull()
  })

  it("blocks the add while a saved record does not read, and offers the reload", async () => {
    backend.entries.set(
      `acct/backupRotations/${OWNER.toLowerCase()}`,
      JSON.stringify({ owner: OWNER, phase: "typo" }),
    )
    rotations = testRotations(backend)
    openTestSession({
      ...chain(),
      auth: fakeAuth(),
      backupRotations: rotations,
      backupRotation: rotationsOver(rotations),
      backupPasskeyDeps,
    })
    h.deps = makeBackupAddDeps({ store: rotations }).deps
    await mount()
    await flush(2)
    expect(start()).toBeNull()
    expect(panel()).toBeNull()
    const retry = container.querySelector<HTMLButtonElement>('[data-testid="backup-store-retry"]')
    expect(retry?.textContent).toBe(unreadableCopy.reload)
  })

  it("acts on no record while the account read is still out", async () => {
    let settle: (identity: unknown) => void = () => {}
    h.resolveOxideIdentity.mockReturnValue(new Promise((resolve) => (settle = resolve)))
    const other = `0x${"22".repeat(20)}`
    await rotations.put(signedRecord({ owner: other, phase: "funded", ...sent() }))
    await mount()
    await flush(3)
    // A1's head at once, rather than a loading screen.
    expect(byTestId("backup-keys-loading")).not.toBeNull()
    expect(start()).toBeNull()
    expect(panel()).toBeNull()
    expect(h.depsBuilt).toBe(0)
    expect((await rotations.get(other))?.phase).toBe("funded")
    settle({ kind: "verified", identity: { account: OWNER, nameHash: "0x", generations: [] } })
    await flush(3)
    expect(panel()).toBeNull()
    expect(start()?.disabled).toBe(false)
    expect(h.depsBuilt).toBe(0)
    expect((await rotations.get(other))?.phase).toBe("funded")
  })

  it("treats an identity read that could not conclude as a failed read, with a retry", async () => {
    h.resolveOxideIdentity.mockResolvedValueOnce({ kind: "inconclusive" })
    await mount()
    await flush(2)
    expect(text()).toContain(unreadableCopy.title.keys)
    expect(container.querySelector('[data-testid="keys-retry"]')).toBeNull()
    expect(text()).not.toContain("not registered yet")
    expect(start()).toBeNull()
    const retry = container.querySelector<HTMLButtonElement>('[data-testid="backup-keys-retry"]')
    await act(async () => retry!.click())
    await flush(3)
    expect(start()?.disabled).toBe(false)
  })

  it("offers a retry when the pending record's dependencies cannot be built", async () => {
    h.depsFailures = 1
    await rotations.put(createdRecord())
    await mount()
    await flush(2)
    expect(panel()).toBeNull()
    expect(text()).toContain(unreadableCopy.title.deps)
    expect(text()).toContain(unreadableCopy.lead.online)
    const retry = container.querySelector<HTMLButtonElement>('[data-testid="backup-deps-retry"]')
    await act(async () => retry!.click())
    await flush(2)
    expect(panel()).not.toBeNull()
  })

  it("shows an account that failed to unlock as the dependencies' failure, with Try again", async () => {
    h.accountFailures = 1
    await rotations.put(createdRecord())
    await mount()
    await flush(2)
    expect(panel()).toBeNull()
    expect(text()).toContain(unreadableCopy.title.deps)
    expect(byTestId("backup-deps-retry")).not.toBeNull()
    expect(h.depsBuilt).toBe(0)
  })

  it("retries the account's unlock from Try again, and keeps the failure while it fails again", async () => {
    h.accountFailures = 2
    await rotations.put(createdRecord())
    await mount()
    await flush(2)
    await act(async () => byTestId("backup-deps-retry")!.click())
    await flush(2)
    expect(h.accountBuilds).toBe(2)
    expect(panel()).toBeNull()
    expect(text()).toContain(unreadableCopy.title.deps)
  })

  it("opens the pending record's panel once Try again unlocks the account", async () => {
    h.accountFailures = 1
    await rotations.put(createdRecord())
    await mount()
    await flush(2)
    await act(async () => byTestId("backup-deps-retry")!.click())
    await flush(2)
    expect(h.depsBuilt).toBe(1)
    expect(panel()).not.toBeNull()
  })

  it("reads the keys again once the rotation is done, before Done is pressed", async () => {
    await rotations.put(signedRecord({ phase: "installed" }))
    await mount()
    await flush(2)
    const reads = h.readAuthKeysCounted.mock.calls.length
    listKeys(2)
    await act(() => rotations.put(signedRecord({ phase: "done" })))
    await flush(2)
    expect(h.readAuthKeysCounted.mock.calls.length).toBeGreaterThan(reads)
  })
})

describe("the Passkeys modal's key read", () => {
  it("reads nothing before the sheet opens, and shows the last read at once on a reopen", async () => {
    expect(h.readAuthKeysCounted).not.toHaveBeenCalled()
    await mount()
    expect(start()?.disabled).toBe(false)
    const land = holdRead()
    await reopen()
    // The last read's A1, its button idle while this open's own count is out.
    expect(start()?.disabled).toBe(false)
    await walkTo("intro")
    expect(start()?.disabled).toBe(true)
    await land(1)
    expect(proceed()).not.toBeNull()
  })

  it("lists the second key once a reopen's read finds it", async () => {
    await mount()
    listKeys(2)
    await reopen()
    expect(start()).toBeNull()
    expect(rows()).toHaveLength(2)
  })

  it("joins the read still out when the sheet reopens", async () => {
    const land = holdRead()
    await mount()
    await reopen()
    expect(readOut()).toBe(true)
    await land(1)
    expect(h.readAuthKeysCounted).toHaveBeenCalledTimes(1)
    expect(start()?.disabled).toBe(false)
  })

  it("waits on a retry after a failed first read", async () => {
    h.readAuthKeysCounted.mockRejectedValueOnce(new Error("rpc"))
    await mount()
    expect(keysRetry()).not.toBeNull()
    const land = holdRead()
    await act(async () => keysRetry()!.click())
    expect(readOut()).toBe(true)
    await land(1)
    expect(start()?.disabled).toBe(false)
  })

  it("shows a failed re-read, and a retry from it waits rather than showing the last keys", async () => {
    await mount()
    h.readAuthKeysCounted.mockRejectedValueOnce(new Error("rpc"))
    await reopen()
    expect(keysRetry()).not.toBeNull()
    const land = holdRead()
    await act(async () => keysRetry()!.click())
    expect(readOut()).toBe(true)
    await land(1)
    expect(start()?.disabled).toBe(false)
  })

  it("waits on a reopen's read after a failed re-read, rather than showing the last keys", async () => {
    await mount()
    h.readAuthKeysCounted.mockRejectedValueOnce(new Error("rpc"))
    await reopen()
    expect(keysRetry()).not.toBeNull()
    const land = holdRead()
    await reopen()
    expect(readOut()).toBe(true)
    await land(1)
    expect(start()?.disabled).toBe(false)
  })

  it("waits on a reopen's read after a failed first read", async () => {
    h.readAuthKeysCounted.mockRejectedValueOnce(new Error("rpc"))
    await mount()
    expect(keysRetry()).not.toBeNull()
    const land = holdRead()
    await reopen()
    expect(readOut()).toBe(true)
    await land(1)
    expect(start()?.disabled).toBe(false)
  })

  it.each([
    ["removed", {}],
    ["kept while its sweep is watched", { sweep: SWEEP }],
  ])("lists the keys once a finished backup is closed, its record %s", async (_, over) => {
    await rotations.put(signedRecord({ phase: "done", ...sent({ outcome: "swept" }), ...over }))
    await mount()
    await flush(2)
    listKeys(2)
    await act(async () => byTestId("backup-done")!.click())
    await flush(3)
    expect(rows()).toHaveLength(2)
  })

  it("reads the keys of the account the session moves to", async () => {
    await mount()
    const other = `0x${"34".repeat(32)}`
    listKeys(2)
    await act(async () => setIdentity({ address: other, handle: "calm-heron-7" }))
    await flush(3)
    expect(h.resolveOxideIdentity).toHaveBeenLastCalledWith(
      GENERATIONS,
      BOOTSTRAP,
      other,
      expect.anything(),
    )
    expect(rows()).toHaveLength(2)
  })

  it("waits on the read of an account it returns to after that account's read failed", async () => {
    h.readAuthKeysCounted.mockRejectedValueOnce(new Error("rpc"))
    await mount()
    expect(keysRetry()).not.toBeNull()
    await act(async () => setIdentity({ address: `0x${"34".repeat(32)}`, handle: "calm-heron-7" }))
    await flush(3)
    expect(start()?.disabled).toBe(false)
    const land = holdRead()
    await act(async () => setIdentity({ address: L2_ADDRESS, handle: "brave-otter-42" }))
    await flush(2)
    expect(readOut()).toBe(true)
    await land(1)
    expect(start()?.disabled).toBe(false)
  })
})

describe("the Passkeys sheet's sign-out", () => {
  it("opens the logout prompt from B4 when only the first passkey can approve, and backs out", async () => {
    await rotations.put(createdRecord())
    const flow = makeFlowDeps({ store: rotations }).deps
    vi.mocked(flow.prepare).mockRejectedValueOnce(new WalletError("account.firstPasskeyRequired"))
    h.flowDeps = flow
    await mount(
      <MemoryRouter>
        <PasskeysSheet from="settings_row" onClose={onClose} />
      </MemoryRouter>,
    )
    await flush()
    await act(async () => approveButton()!.click())
    await flush(3)
    const signOut = () =>
      container.querySelector<HTMLButtonElement>('[data-testid="backup-first-passkey-sign-out"]')
    await act(async () => signOut()!.click())
    await flush()
    const prompt = () => document.querySelector('[aria-label="Log out"]')
    expect(prompt()).not.toBeNull()
    expect(panel()).toBeNull()
    // Cancel goes back to B4, whose Close leaves as the close button does: asking, over a saved add.
    const cancel = [...prompt()!.querySelectorAll("button")].find((b) => b.textContent === "Cancel")
    await act(async () => cancel!.click())
    await flush()
    expect(prompt()).toBeNull()
    expect(signOut()).not.toBeNull()
    await act(async () => byTestId("backup-first-passkey-close")!.click())
    await flush()
    expect(byTestId("backup-leave-confirm")).not.toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe("the network's sheet raised over a step", () => {
  it("leaves the sheet as the close button does, asking first over a saved add", async () => {
    await rotations.put(createdRecord())
    const flow = makeFlowDeps({ store: rotations }).deps
    vi.mocked(flow.prepare).mockRejectedValueOnce(new RotationRouteNotLiveError("off"))
    h.flowDeps = flow
    await mount()
    await flush()
    await act(async () => approveButton()!.click())
    await flush(3)
    expect(approveButton()).toBeNull()
    const close = container.querySelector<HTMLButtonElement>(
      '[data-testid="backup-unavailable-close"]',
    )
    await act(async () => close!.click())
    await flush()
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => byTestId("backup-leave-confirm")!.click())
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe("leaving a saved add", () => {
  const overlay = () => container.querySelector<HTMLDialogElement>("dialog.ww-modal-overlay")!
  /** The Passkeys sheet's own close button, not the leave sheet's. */
  const closeButton = () =>
    overlay().querySelector<HTMLButtonElement>(":scope > .ww-modal > .ww-modal__close button")!
  const clickOutside = () => act(async () => overlay().click())
  const tap = async (button: HTMLButtonElement | null) => {
    await act(async () => button!.click())
    await flush()
  }

  it("closes on a click outside before the backup is saved", async () => {
    await mount()
    await clickOutside()
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it("stays open on a click outside once it is saved, and asks before the close button leaves", async () => {
    await rotations.put(createdRecord())
    await mount()
    await flush(2)
    await clickOutside()
    expect(onClose).not.toHaveBeenCalled()
    expect(byTestId("backup-leave-confirm")).toBeNull()

    await tap(closeButton())
    expect(onClose).not.toHaveBeenCalled()
    await tap(byTestId("backup-stay"))
    expect(byTestId("backup-leave-confirm")).toBeNull()
    expect(approveButton()).not.toBeNull()

    // Backing out of leaving leaves Cancel asking as before.
    await tap(byTestId("backup-cancel"))
    expect(byTestId("backup-cancel-confirm")).not.toBeNull()
    await tap(byTestId("backup-stay"))

    await tap(closeButton())
    await tap(byTestId("backup-leave-confirm"))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect((await rotations.get(OWNER))?.phase).toBe("created")
  })

  it("closes at once from a step that offers Close, and from a finished add", async () => {
    await paid(session.operations, Date.now(), "withdraw-offers-close")
    await rotations.put(
      signedRecord({ phase: "funded", ...sent({ operationId: "withdraw-offers-close" }) }),
    )
    await mount()
    await flush(2)
    await clickOutside()
    expect(onClose).not.toHaveBeenCalled()
    await tap(closeButton())
    expect(byTestId("backup-leave-confirm")).toBeNull()
    expect(onClose).toHaveBeenCalledTimes(1)

    await reopen()
    await rotations.put(signedRecord({ phase: "done" }))
    await flush(2)
    await clickOutside()
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it.each([
    ["a finished add", signedRecord({ phase: "done" })],
    [
      "a finished recovery",
      signedRecord({ phase: "recovered", recovery: { txHash: `0x${"ab".repeat(32)}` } }),
    ],
  ])(
    "runs Done when the close button leaves %s, so the next open does not show it",
    async (_, record) => {
      await rotations.put(record)
      await mount()
      await flush(2)
      expect(byTestId("backup-done")).not.toBeNull()
      await tap(closeButton())
      await flush(2)
      expect(onClose).toHaveBeenCalledTimes(1)
      expect(await rotations.get(OWNER)).toBeNull()
    },
  )

  it("asks before a failed sheet's Cancel, unless dropping the attempt is its only way on", async () => {
    const parked = (attention: "route" | "corrupt") =>
      signedRecord({ phase: "attention", attention, suspended: "signed" })
    await rotations.put(parked("route"))
    await mount()
    await flush(2)
    await tap(byTestId("backup-failed-cancel"))
    expect(byTestId("backup-cancel-confirm")).not.toBeNull()
    expect(await rotations.get(OWNER)).not.toBeNull()

    await reopen()
    await rotations.put(parked("corrupt"))
    await flush(2)
    await tap(byTestId("backup-failed-cancel"))
    await flush(2)
    expect(byTestId("backup-cancel-confirm")).toBeNull()
    expect(await rotations.get(OWNER)).toBeNull()
  })

  it("asks before Cancel drops the saved attempt", async () => {
    await rotations.put(createdRecord())
    await mount()
    await flush(2)
    await tap(byTestId("backup-cancel"))
    await tap(byTestId("backup-stay"))
    expect(await rotations.get(OWNER)).not.toBeNull()

    await tap(byTestId("backup-cancel"))
    await tap(byTestId("backup-cancel-confirm"))
    await flush(2)
    expect(await rotations.get(OWNER)).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
  })
})
