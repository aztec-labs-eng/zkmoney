import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { POT_SETTLED, potSummary, projectPot, type PotRecord } from "@obsidion/front-core"
import type { PotMember, PotProposalState, PotState } from "@obsidion/sdk"
import type * as actual from "../../../src/features/pots/usePot"

export * from "../../../src/features/pots/usePot"

/** The capture clock's instant, 2026-09-01T12:00Z, in unix seconds. */
const NOW = 1_788_264_000n
const DAY = 86_400n
const UNIT = 10n ** 18n
const address = (n: number) =>
  AztecAddress.fromStringUnsafe(`0x${n.toString(16).padStart(64, "0")}`)
const hex = (n: number) => `0x${n.toString(16).padStart(64, "0")}`

export const ME = address(0xa11ce)
const MAYA = address(0x3a7a)
const SAM = address(0x5a3)
const LEO = address(0x1e0)
const LODGE = address(0x10d6e)

const member = (
  invitee: number,
  account: AztecAddress,
  dollars: bigint,
  tag?: string,
): PotMember => ({
  invitee: new Fr(BigInt(invitee)),
  account,
  shares: dollars * UNIT,
  ...(tag ? { tag } : {}),
})

const proposal = (
  hash: number,
  recipient: AztecAddress,
  dollars: bigint,
  label: string,
  approvers: AztecAddress[],
  executed = false,
): PotProposalState => ({
  hash: new Fr(BigInt(hash)),
  proposer: approvers[0] ?? ME,
  salt: new Fr(1n),
  validUntil: NOW + 20n * DAY,
  recipient,
  amount: dollars * UNIT,
  label,
  approvers,
  executed,
  live: !executed,
})

const config = (members: number, threshold: number, expiresAt: bigint) => ({
  token: address(0x70c),
  transferCap: 2_583n * UNIT,
  minContribution: 50n * UNIT,
  threshold,
  maxMembers: members,
  expiresAt,
})

const record = (n: number, name: string, invites?: number): PotRecord => ({
  address: hex(0x9000 + n),
  secret: hex(0x5000 + n),
  classId: hex(0x0c1a55),
  chainId: 11155111,
  rollupVersion: 1,
  name,
  invite: hex(0x7000 + n * 10),
  ...(invites
    ? { invites: Array.from({ length: invites }, (_, i) => hex(0x7000 + n * 10 + i + 1)) }
    : {}),
  addedAt: 1_000 - n,
})

/** Three pots: one waiting for this account's approval, one ready to pay out, one ended. */
export const POTS: PotRecord[] = [
  record(1, "Ski trip", 3),
  record(2, "Sam's 30th gift"),
  record(3, "Lisbon flat"),
]

const STATES: Record<string, PotState> = {
  [POTS[0]!.secret]: {
    config: config(4, 3, NOW + 30n * DAY),
    invitees: [11, 12, 13, 14].map((n) => new Fr(BigInt(n))),
    members: [member(11, ME, 200n), member(12, MAYA, 150n, "maya"), member(13, SAM, 150n, "sam")],
    paid: 120n * UNIT,
    refunded: [],
    proposals: [
      proposal(1, LODGE, 120n, "Lodge deposit", [MAYA, SAM, ME], true),
      proposal(2, MAYA, 300n, "Lift passes", [MAYA, SAM]),
    ],
    anchorBlock: 100,
    anchorTime: NOW,
  },
  [POTS[1]!.secret]: {
    config: config(5, 3, NOW + 12n * DAY),
    invitees: [21, 22, 23, 24, 25].map((n) => new Fr(BigInt(n))),
    members: [
      member(21, LEO, 50n, "leo"),
      member(22, ME, 50n),
      member(23, MAYA, 50n, "maya"),
      member(24, address(0xb0b), 50n, "bob"),
      member(25, address(0xca7), 50n, "cat"),
    ],
    paid: 0n,
    refunded: [],
    proposals: [proposal(3, SAM, 250n, "The watch", [LEO, MAYA, ME])],
    anchorBlock: 100,
    anchorTime: NOW,
  },
  [POTS[2]!.secret]: {
    config: config(3, 2, NOW - 2n * DAY),
    invitees: [31, 32, 33].map((n) => new Fr(BigInt(n))),
    members: [member(31, SAM, 300n, "sam"), member(32, ME, 260n), member(33, LEO, 240n, "leo")],
    paid: 400n * UNIT,
    refunded: [],
    proposals: [proposal(4, LODGE, 400n, "Two nights in Alfama", [SAM, ME], true)],
    anchorBlock: 100,
    anchorTime: NOW,
  },
}

/** The pot an invite link opens, which this account has not joined: its link's fragment is in `pots.json`. */
STATES[hex(0x5004)] = {
  config: config(4, 2, NOW + 25n * DAY),
  invitees: [41, 42, 43, 44].map((n) => new Fr(BigInt(n))),
  members: [member(41, MAYA, 80n, "maya"), member(42, LEO, 60n, "leo")],
  paid: 0n,
  refunded: [],
  proposals: [],
  anchorBlock: 100,
  anchorTime: NOW,
}

/** A pot this account just made, its open and join not landed. Only its own screen shows it. */
const OPENING = record(5, "Weekend cabin", 2)
const opening = projectPot(undefined, [
  {
    type: "open",
    config: config(3, 2, NOW + 14n * DAY),
    invitees: [51, 52, 53].map((n) => new Fr(BigInt(n))),
    at: NOW,
  },
  { type: "join", member: member(51, ME, 100n) },
])!

export const usePotList: typeof actual.usePotList = () => ({ pots: POTS, loaded: true })

export const usePotRecord: typeof actual.usePotRecord = (at) =>
  [...POTS, OPENING].find((r) => r.address.toLowerCase() === at?.toLowerCase())

export const usePot: typeof actual.usePot = (key) => {
  const me = ME.toString()
  if (key?.secret === OPENING.secret) {
    const summary = potSummary(opening.state, me)
    return { read: { status: "pending", refreshing: false }, ...opening, summary, me }
  }
  const state = key && STATES[key.secret]
  if (!state) return { read: { status: "pending", refreshing: false }, unsettled: POT_SETTLED }
  return {
    read: { status: "ready", value: state, refreshing: false },
    state,
    unsettled: POT_SETTLED,
    summary: potSummary(state, me),
    me,
  }
}

export const useDecimals: typeof actual.useDecimals = () => 18

export const useTransferCap: typeof actual.useTransferCap = () => 2_583n * UNIT
