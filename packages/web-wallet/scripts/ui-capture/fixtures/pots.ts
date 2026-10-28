/**
 * `potsFixture=lisbon|contacts|setup|invited|paid|activity|ski`: groups and pots in the real
 * stores, plus the chain reads a pot screen makes, answered from the same data. Names and amounts
 * are synthetic.
 */
import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { Point } from "@aztec-labs/foundation/curves/grumpkin"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import type { SplitLinkStatus } from "@obsidion/core/types"
import {
  ContactStorage,
  GroupLedgerStore,
  PotSignatureStore,
  PotStatusStore,
  potInviteRequestId,
  potStatusSnapshot,
  type GroupExpense,
  type StoredRequest,
} from "@obsidion/front-core"
import {
  computePotProposalHash,
  encodePaylinkInline,
  encodePotPubkey,
  newPotProposal,
  potProposalToWire,
  type PaylinkParams,
  type PotProposal,
} from "@obsidion/sdk"
import { keccak256, parseUnits, toHex } from "viem"
import { getConfig } from "../../../src/config/env"
import { isDemoMode } from "../../../src/dev/demoFlag"
import { DEMO_HANDLE, DEMO_L2_ADDRESS } from "../../../src/dev/demoFixtures"
import { groupManifestUrl } from "../../../src/features/group/groupManifest"
import { GROUP_POT_LOG_KEY, type PotLog } from "../../../src/features/group/groupPotEvents"
import {
  noteGroupMember,
  rememberGroup,
  type GroupMember,
} from "../../../src/features/group/groupStore"
import { rememberLink } from "../../../src/features/paylink/linkRecords"
import { accountLocalStorage } from "../../../src/platform/storage/accountLocalStorage"
import { getActiveStorageId } from "../../../src/platform/storage/activeStorage"
import { contactsWriteLock } from "../../../src/platform/storage/contactsLock"
import { session } from "../../../src/platform/session"
import { webStorage } from "../../../src/platform/storage/WebStorageAdapter"
import { walletStorage } from "../../../src/platform/storage/walletStorage"
import { field } from "./data"
import { seedPotActivity } from "./pot-activity"

const VARIANTS = ["lisbon", "contacts", "setup", "invited", "paid", "activity", "ski"] as const
type Variant = (typeof VARIANTS)[number]
const KEY = "ui-capture.pots"

/** The latched variant, or null outside a pots capture. */
export function potsState(): Variant | null {
  if (!isDemoMode()) return null
  const requested = new URLSearchParams(location.search).get("potsFixture")
  const value = requested ?? sessionStorage.getItem(KEY)
  if (value === null) return null
  if (!VARIANTS.includes(value as Variant)) throw new Error(`Unknown pots fixture: ${value}`)
  sessionStorage.setItem(KEY, value)
  return value as Variant
}

const usd = (value: string) => parseUnits(value, 18)
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const day = (iso: string) => Math.floor(Date.parse(`${iso}T00:00:00Z`) / 1000)

export const LISBON = "1788177600000-lisbon"
const SKI = "1788177600000-ski"
/** Every seeded pot saves: it holds this zk-sUSDS and its arrivals come through this portal. */
export const SAVINGS_TOKEN = AztecAddress.fromStringUnsafe(field("2e"))
export const SAVINGS_PORTAL = EthAddress.fromString(`0x${"2d".padStart(40, "0")}`)
/** The grumpkin generator: a valid point for rosters whose keys nothing here verifies. */
const KEY_POINT = Point.fromString(
  "0x00000000000000000000000000000000000000000000000000000000000000010000000000000002cf135e7506a45d632d270d45f1181294833fc48d823f272c",
)
const PUBKEY = encodePotPubkey(KEY_POINT)

const person = (tag: string, byte: string): GroupMember => ({
  tag,
  address: field(byte),
  signerPubkey: PUBKEY,
})
const MAYA = person("maya", "21")
const SAM = person("sam", "22")
const ADA = person("ada", "23")
const RIVER = person("river", "24")
const me = (): GroupMember => ({ tag: DEMO_HANDLE, address: DEMO_L2_ADDRESS, signerPubkey: PUBKEY })

/** A pot: its link and the chain view its screen reads. */
interface PotFixture {
  fragment: string
  params: PaylinkParams
  status: SplitLinkStatus
  /** Proposals and the slots that signed them. */
  proposals: { proposal: PotProposal; signers: number[]; at: number }[]
  /** What the savings have earned so far, in DAI. */
  earned: bigint
}

const pots = new Map<string, PotFixture>()

export function potFixture(fragment: string): PotFixture | undefined {
  return pots.get(fragment)
}

/** This wallet's seeded pot with the same roster, as a create would mint it. */
export function potFixtureByRoster(tags: string[]): PotFixture | undefined {
  return [...pots.values()].find((p) => p.params.memberTags?.join() === tags.join())
}

/** The seeded earnings of the pot at `escrow`. */
export function potFixtureEarned(escrow: string): bigint {
  const key = escrow.toLowerCase()
  return (
    [...pots.values()].find((p) => fixtureEscrow(p.fragment).toString().toLowerCase() === key)
      ?.earned ?? 0n
  )
}

/** A stable stand-in for the escrow address a fragment derives. */
export function fixtureEscrow(fragment: string): AztecAddress {
  return AztecAddress.fromStringUnsafe(`0x00${keccak256(toHex(fragment)).slice(4)}`)
}

/** Proposals the fixture counts as run: every one with enough signatures. */
export function executedHashes(pot: PotFixture): Set<string> {
  const need = pot.status.mode === "creator-only" ? 1 : pot.status.threshold
  return new Set(
    pot.proposals
      .filter((p) => p.signers.length >= need)
      .map((p) => computePotProposalHash(p.proposal).toLowerCase()),
  )
}

function pot(input: {
  roster: GroupMember[]
  name: string
  mode: "multisig" | "creator-only"
  threshold: number
  goal?: string
  date?: string
  groupId?: string
  added: string[]
  held: string
  earned?: string
  ended?: "closed"
  proposals?: PotFixture["proposals"]
}): PotFixture {
  const params: PaylinkParams = {
    // Distinct per pot: Activity matches a pot's own add to it by its secret.
    secret: new Fr(
      BigInt(keccak256(toHex(`${input.name}:${input.roster.map((m) => m.tag)}`))) >> 8n,
    ),
    paylinkType: "paylinkSplit",
    classId: new Fr(0x5002n),
    chainId: 31337,
    rollupVersion: 1,
    fallbackKeyHash: new Fr(0x5003n),
    members: input.roster.map((m) => AztecAddress.fromStringUnsafe(m.address!)),
    signerPubkeys: input.roster.map(() => KEY_POINT),
    memberTags: input.roster.map((m) => m.tag),
    name: input.name,
    potMode: input.mode,
    potThreshold: input.threshold,
    potExpiresAt: 0n,
    potToken: SAVINGS_TOKEN,
    potArrivalPortal: SAVINGS_PORTAL,
    ...(input.goal ? { potGoal: usd(input.goal) } : {}),
    ...(input.date ? { potDate: day(input.date) } : {}),
    ...(input.groupId ? { potGroupId: input.groupId } : {}),
  }
  const slots = input.added.map(usd)
  const fragment = encodePaylinkInline(params)
  const fixture: PotFixture = {
    fragment,
    params,
    proposals: input.proposals ?? [],
    earned: usd(input.earned ?? "0"),
    status: {
      memberCount: slots.length,
      mode: input.mode,
      threshold: input.threshold,
      expiresAt: 0n,
      tokenAddress: SAVINGS_TOKEN.toString(),
      arrivalPortal: SAVINGS_PORTAL.toString(),
      ended: input.ended ?? null,
      settled: !!input.ended,
      slots: input.ended ? slots.map(() => 0n) : slots,
      potTotal: input.ended ? 0n : slots.reduce((a, b) => a + b, 0n),
      held: usd(input.held),
      contributions: slots
        .map((amount, memberIndex) => ({ memberIndex, amount }))
        .filter((c) => c.amount > 0n),
      pendingPayouts: [],
      approvedActions: 0,
    },
  }
  pots.set(fragment, fixture)
  return fixture
}

const memberAddress = (m: GroupMember) => AztecAddress.fromStringUnsafe(m.address!)

/** The group's pot, and @maya asks for $600. */
function flightsPot(now: number, ended: boolean): PotFixture {
  const roster = [me(), MAYA, SAM, ADA]
  const payMaya = newPotProposal("pay", 4, {
    salt: new Fr(0x6002n),
    legs: [{ to: memberAddress(MAYA), amount: usd("600") }],
    debits: [usd("164.52"), usd("145.16"), usd("145.16"), usd("145.16")],
    memo: "Booking flights on Friday",
  })
  const close = newPotProposal("close", 4, {
    salt: new Fr(0x6003n),
    shares: ["293.50", "253.50", "439.50", "253.50"].map(usd),
    settles: { groupId: LISBON, round: "1" },
  })
  return pot({
    roster,
    name: "Flights",
    mode: "multisig",
    threshold: 2,
    goal: "2000",
    date: "2026-12-01",
    groupId: LISBON,
    added: ["340", "300", "300", "300"],
    held: ended ? "0" : "1240",
    earned: ended ? "14.60" : "8.20",
    ...(ended ? { ended: "closed" as const } : {}),
    proposals: [
      ...(ended
        ? [{ proposal: close, signers: [0, 1], at: now - HOUR }]
        : [{ proposal: payMaya, signers: [1], at: now - HOUR }]),
    ],
  })
}

function standalonePot(): PotFixture {
  return pot({
    roster: [me(), MAYA, ADA],
    name: "Sam's 30th gift",
    mode: "creator-only",
    threshold: 1,
    goal: "600",
    date: "2026-11-12",
    added: ["100", "100", "100"],
    held: "600",
    earned: "2.10",
  })
}

/** The same gift collected by someone else: what a contributor outside the roster opens. */
function chipInPot(): PotFixture {
  return pot({
    roster: [RIVER, MAYA, ADA],
    name: "Sam's 30th gift",
    mode: "creator-only",
    threshold: 1,
    goal: "600",
    date: "2026-11-12",
    added: ["100", "100", "100"],
    held: "400",
  })
}

/** `potsEntry=chip-in`: the shared link of a pot this wallet is not in. */
export function potsEntryPath(entry: string): string {
  const fragment = [...pots.values()].find((p) => p.params.memberTags?.[0] === "river")?.fragment
  if (entry !== "chip-in" || !fragment) throw new Error(`Unknown pots entry: ${entry}`)
  return `/link#${fragment}`
}

function expense(
  e: Omit<GroupExpense, "groupId" | "signature" | "splitKind" | "recordedBy"> & {
    splitKind?: GroupExpense["splitKind"]
  },
): GroupExpense {
  return { groupId: "", splitKind: "equal", recordedBy: e.payerTag, signature: "capture", ...e }
}

async function seedLedger(groupId: string, expenses: GroupExpense[]): Promise<void> {
  for (const e of expenses)
    await GroupLedgerStore.get(webStorage).addExpense(groupId, { ...e, groupId })
}

/** Thursday poker, Flat 4B and Five-a-side: rows for the Groups list. */
async function seedOtherGroups(now: number): Promise<void> {
  const tags = (names: string[]) => names.map((tag, i) => person(tag, (0x10 + i).toString(16)))
  const groups = [
    {
      groupId: "1787400000000-poker",
      name: "Thursday poker",
      members: [me(), ...tags(["theo", "nina", "omar", "lena", "kofi"])],
    },
    { groupId: "1786800000000-flat", name: "Flat 4B", members: [me(), ...tags(["tom", "lena"])] },
    {
      groupId: "1786200000000-fives",
      name: "Five-a-side",
      members: [
        me(),
        ...tags(["theo", "nina", "omar", "lena", "kofi", "tom", "ivy", "noor", "jun"]),
      ],
    },
  ]
  // The game's pot has no goal, so its row names it rather than drawing a strip.
  const game = pot({
    roster: groups[0]!.members,
    name: "Game 9",
    mode: "multisig",
    threshold: 2,
    groupId: "1787400000000-poker",
    added: ["100", "50", "50", "100", "50", "50"],
    held: "400",
  })
  await GroupLedgerStore.get(webStorage).addPot("1787400000000-poker", {
    groupId: "1787400000000-poker",
    potFragment: game.fragment,
    name: "Game 9",
    by: DEMO_HANDLE,
    startedAt: now - 3 * DAY,
    signature: "capture",
  })
  groups.forEach((g, i) =>
    rememberGroup(
      accountLocalStorage,
      { ...g, role: "created", openedAt: now - (10 + i) * DAY },
      now - (10 + i) * DAY,
    ),
  )
  await seedLedger("1787400000000-poker", [
    expense({
      id: "poker-1",
      payerTag: DEMO_HANDLE,
      description: "Chips and snacks",
      amount: usd("72"),
      between: groups[0]!.members.map((m) => m.tag),
      recordedAt: now - 2 * DAY,
    }),
  ])
  await seedLedger("1786800000000-flat", [
    ...Array.from({ length: 11 }, (_, i) =>
      expense({
        id: `flat-${i}`,
        payerTag: "tom",
        description: "Groceries",
        amount: usd("20"),
        between: ["tom", "lena"],
        recordedAt: now - (30 - i) * DAY,
      }),
    ),
    expense({
      id: "flat-11",
      payerTag: "lena",
      description: "Internet",
      amount: usd("127.50"),
      between: [DEMO_HANDLE, "tom", "lena"],
      recordedAt: now - 3 * DAY,
    }),
  ])
}

async function seedLisbon(now: number, openedAt?: number): Promise<void> {
  rememberGroup(
    accountLocalStorage,
    {
      groupId: LISBON,
      name: "Lisbon trip",
      members: [me(), MAYA, SAM, ADA],
      role: "created",
      ...(openedAt ? { openedAt } : {}),
    },
    now - 2 * DAY,
  )
}

async function seedLisbonLedger(now: number, flights: PotFixture): Promise<void> {
  const store = GroupLedgerStore.get(webStorage)
  const dinnerAt = now - 3 * HOUR
  const dinner = expense({
    id: "lisbon-dinner",
    payerTag: "sam",
    description: "Dinner",
    amount: usd("186"),
    between: [DEMO_HANDLE, "maya", "sam", "ada"],
    recordedAt: dinnerAt,
  })
  await seedLedger(LISBON, [dinner])
  await store.addMessage(LISBON, {
    groupId: LISBON,
    id: "lisbon-msg-1",
    text: "Dinner was amazing. Put it on the tab",
    sentBy: "sam",
    sentAt: dinnerAt + MINUTE,
    signature: "capture",
  })
  await store.addMessage(LISBON, {
    groupId: LISBON,
    id: "lisbon-msg-2",
    text: "Approving now. Get the window seats",
    sentBy: DEMO_HANDLE,
    sentAt: now - 30 * MINUTE,
    signature: "capture",
  })
  const react = (targetId: string, symbol: "heart" | "thumbs", reactedBy: string, at: number) =>
    store.addReaction(LISBON, {
      groupId: LISBON,
      targetId,
      symbol,
      action: "add",
      reactedBy,
      reactedAt: at,
      signature: "capture",
    })
  for (const tag of ["maya", "ada", "sam"]) await react(dinner.id, "heart", tag, dinnerAt + MINUTE)
  await react(dinner.id, "thumbs", "maya", dinnerAt + 2 * MINUTE)
  await store.addPot(LISBON, {
    groupId: LISBON,
    potFragment: flights.fragment,
    name: "Flights",
    by: DEMO_HANDLE,
    startedAt: now - 6 * HOUR,
    signature: "capture",
  })
  // The group feed's log of the pot as this device has read it: everyone's adds seen, @ada's today.
  const ada = flights.params.memberTags!.indexOf("ada")
  const log: PotLog = {
    seen: flights.status.slots.map(String),
    adds: [{ member: ada, amount: usd("300").toString(), at: now - 75 * MINUTE }],
  }
  const escrow = fixtureEscrow(flights.fragment).toString().toLowerCase()
  accountLocalStorage.setItem(GROUP_POT_LOG_KEY, JSON.stringify({ [escrow]: log }))
}

/** Signatures and the status snapshot the group screens read without opening the pot. */
async function seedPotStores(fixture: PotFixture, now: number): Promise<void> {
  const escrow = fixtureEscrow(fixture.fragment).toString()
  for (const { proposal, signers, at } of fixture.proposals) {
    const proposalHash = computePotProposalHash(proposal)
    for (const [i, memberIndex] of signers.entries()) {
      await PotSignatureStore.get(webStorage).addIfAbsent(escrow, {
        proposalHash,
        proposal: potProposalToWire(proposal),
        memberIndex,
        pubkey: PUBKEY,
        signature: `0x${"ab".repeat(64)}`,
        ...(memberIndex === 0
          ? { mine: true }
          : { senderTag: fixture.params.memberTags![memberIndex] }),
        receivedAt: at + i * MINUTE,
      })
    }
  }
  await PotStatusStore.get(webStorage).put(
    escrow,
    potStatusSnapshot(
      { fragment: fixture.fragment, name: fixture.params.name },
      fixture.status,
      now,
    ),
  )
}

function requestRow(
  row: Partial<StoredRequest> &
    Pick<StoredRequest, "id" | "contactTag" | "direction" | "status" | "createdAt">,
): StoredRequest {
  return {
    amount: 0,
    asset: "DAI",
    kind: "contact",
    amountAtomic: "0",
    tokenDecimals: 18,
    invite: "split-pot",
    potKind: "group",
    potName: "Lisbon trip",
    networkId: getConfig().network,
    ...row,
  }
}

async function seedRequests(rows: StoredRequest[]): Promise<void> {
  const store = session().requests
  for (const row of rows) await store.add(row)
}

/** Tagged contacts with pot keys, as a handshake leaves them; picked by the new group and pot forms. */
async function seedContacts(): Promise<void> {
  const contacts = ContactStorage.get(webStorage, contactsWriteLock)
  await contacts.initialize()
  await contacts.addEntries(
    [MAYA, SAM, ADA].map((m) => ({
      name: m.tag,
      tag: m.tag,
      address: m.address!,
      addressKind: "aztec-l2" as const,
      verified: true,
      potSigningPubkey: PUBKEY,
    })),
  )
}

export async function seedPots(variant: Variant): Promise<void> {
  // Group and link indexes live under the account namespace the session commit names.
  await walletStorage.flush()
  if (!getActiveStorageId()) throw new Error("Pots fixture needs a committed account namespace")
  const now = Date.now()
  pots.clear()

  if (variant === "setup") {
    await seedLisbon(now)
    noteGroupMember(accountLocalStorage, LISBON, MAYA, now - 5 * MINUTE)
    await seedRequests([
      requestRow({
        id: potInviteRequestId(LISBON, "maya"),
        contactTag: "maya",
        direction: "outgoing",
        status: "accepted",
        createdAt: now - 5 * MINUTE,
        signingPubkey: PUBKEY,
      }),
      requestRow({
        id: potInviteRequestId(LISBON, "sam"),
        contactTag: "sam",
        direction: "outgoing",
        status: "pending",
        createdAt: now - 5 * MINUTE,
      }),
      requestRow({
        id: potInviteRequestId(LISBON, "ada"),
        contactTag: "ada",
        direction: "outgoing",
        status: "pending",
        createdAt: now - 5 * MINUTE,
      }),
    ])
    return
  }
  if (variant === "ski") {
    // No pot, @maya not joined yet, and one cost the viewer paid.
    rememberGroup(
      accountLocalStorage,
      {
        groupId: SKI,
        name: "Ski trip",
        members: [me(), { tag: "maya" }],
        role: "created",
        openedAt: now - DAY,
      },
      now - DAY,
    )
    await seedLedger(SKI, [
      expense({
        id: "ski-pizza",
        payerTag: DEMO_HANDLE,
        description: "Beer and pizza",
        amount: usd("25"),
        between: [DEMO_HANDLE, "maya"],
        recordedAt: now - 20 * MINUTE,
      }),
    ])
    return
  }
  if (variant === "invited") {
    const link = groupManifestUrl(location.origin, {
      groupId: LISBON,
      name: "Lisbon trip",
      members: [MAYA, me(), SAM, ADA],
    })
    await seedRequests([
      requestRow({
        id: potInviteRequestId(LISBON, DEMO_HANDLE),
        contactTag: "maya",
        direction: "incoming",
        status: "pending",
        createdAt: now - 5 * MINUTE,
        link,
        note: "Group invite: Lisbon trip (4 members)",
      }),
    ])
    // What the group has already shared with the roster before this member answers.
    const flights = flightsPot(now, false)
    await seedLisbonLedger(now, flights)
    await seedPotStores(flights, now)
    return
  }

  await seedLisbon(now, now - 2 * DAY)
  await seedOtherGroups(now)
  const flights = flightsPot(now, variant === "paid")
  const gift = standalonePot()
  chipInPot()
  await seedLisbonLedger(now, flights)
  for (const fixture of [flights, gift]) await seedPotStores(fixture, now)
  rememberLink(
    accountLocalStorage,
    {
      fragment: flights.fragment,
      flavor: "split",
      role: "created",
      detail: "4 members",
      name: "Flights",
    },
    now - 26 * HOUR,
  )
  rememberLink(
    accountLocalStorage,
    {
      fragment: gift.fragment,
      flavor: "split",
      role: "created",
      detail: "3 members",
      name: "Sam's 30th gift",
    },
    now - 5 * DAY,
  )
  if (variant === "contacts") await seedContacts()
  if (variant === "activity") {
    const seeded = (fixture: PotFixture) => ({
      fragment: fixture.fragment,
      escrow: fixtureEscrow(fixture.fragment).toString(),
      name: fixture.params.name!,
      secret: fixture.params.secret.toString(),
    })
    await seedPotActivity({
      now,
      flights: seeded(flights),
      gift: seeded(gift),
      groupId: LISBON,
      maya: MAYA.address!,
    })
  }
}
