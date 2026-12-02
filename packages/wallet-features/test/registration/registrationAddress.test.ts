// @vitest-environment node
// Whether a registration's address waits on its broadcast before the deposit screen offers it.
import { describe, expect, it } from "vitest"
import { REGISTRATION_SCHEDULE_DEFAULTS } from "@obsidion/core/constants"
import type { BroadcastState, PendingRegistrationRecord } from "@obsidion/front-core/headless"
import { selectRegistrationAddressWithheld } from "../../src/registration/registrationAddress"

const RANDOM = REGISTRATION_SCHEDULE_DEFAULTS.earned_tag

const pendingRecord = (
  over: Partial<PendingRegistrationRecord> = {},
): PendingRegistrationRecord => ({
  account: "0x00000000000000000000000000000000000000f1",
  tag: "taga",
  nameHash: `0x${"11".repeat(32)}`,
  l2Address: `0x${"22".repeat(32)}`,
  r1Key: { qx: `0x${"a1".repeat(32)}`, qy: `0x${"a2".repeat(32)}` },
  credentialId: "Y3JlZC1pZC0wMDE",
  l1ChainId: 11155111,
  sipaAddress: "0x00000000000000000000000000000000000000c3",
  fee: String(RANDOM.fee),
  beneficiary: "0x00000000000000000000000000000000000000b5",
  depositToken: "0x00000000000000000000000000000000000000d4",
  broadcast: true,
  phase: "awaiting_deposit",
  retries: 0,
  startTime: 0,
  ...over,
})

/** The address's record on the deposit rail, holding its broadcast job at `state`. */
const rail = (state: BroadcastState) => ({
  broadcast: {
    kind: "registration" as const,
    source: {
      type: "registration" as const,
      account: "0x00000000000000000000000000000000000000f1",
    },
    state,
    createdAt: 0,
    failures: 0,
  },
})
const BACKUP = {
  backup: { pubkey: { qx: "0x01", qy: "0x02" }, credentialId: "0x03", envelope: "0x04" },
} satisfies Partial<PendingRegistrationRecord>
const NON_DISCOVERABLE = { nonDiscoverable: true } satisfies Partial<PendingRegistrationRecord>
const NON_DISCOVERABLE_BACKUP = {
  backup: { ...BACKUP.backup, nonDiscoverable: true },
} satisfies Partial<PendingRegistrationRecord>

const record = pendingRecord({ broadcast: false })

describe("selectRegistrationAddressWithheld", () => {
  it.each<[string, Partial<PendingRegistrationRecord>]>([
    ["a backup that stores nothing", NON_DISCOVERABLE_BACKUP],
    ["a sign-up passkey that stores nothing", NON_DISCOVERABLE],
  ])("holding %s, withholds the address until its broadcast lands", (_, over) => {
    expect(
      selectRegistrationAddressWithheld(
        pendingRecord({ broadcast: false, ...over }),
        undefined,
        true,
      ),
    ).toBe(true)
    const sent = pendingRecord({ broadcast: true, ...over })
    for (const state of ["queued", "proving", "sent"] satisfies BroadcastState[])
      expect(selectRegistrationAddressWithheld(sent, rail(state), true)).toBe(true)
    expect(selectRegistrationAddressWithheld(sent, rail("landed"), true)).toBe(false)
  })

  it("offers an address whose passkeys any authenticator returns before its broadcast", () => {
    expect(selectRegistrationAddressWithheld(record, undefined, true)).toBe(false)
  })

  it("offers a discoverable sign-up with a discoverable backup while the job is queued", () => {
    expect(
      selectRegistrationAddressWithheld(
        pendingRecord({ broadcast: true, ...BACKUP }),
        rail("queued"),
        true,
      ),
    ).toBe(false)
  })

  it("offers an address an older build published, with no broadcast job", () => {
    for (const over of [NON_DISCOVERABLE_BACKUP, NON_DISCOVERABLE]) {
      const published = pendingRecord({ broadcast: true, ...over })
      expect(selectRegistrationAddressWithheld(published, undefined, true)).toBe(false)
      expect(selectRegistrationAddressWithheld(published, {}, true)).toBe(false)
    }
  })

  it("waits on nothing for an address whose predecessor spent the rail", () => {
    const spent = pendingRecord({
      broadcast: false,
      ...NON_DISCOVERABLE_BACKUP,
      replaced: { sipaAddress: record.sipaAddress, refunded: false, broadcastSpent: true },
    })
    expect(selectRegistrationAddressWithheld(spent, undefined, true)).toBe(false)
  })

  it("keeps offering an address whose broadcast landed once when the address is paid again", () => {
    for (const over of [NON_DISCOVERABLE, NON_DISCOVERABLE_BACKUP]) {
      const sent = pendingRecord({ broadcast: true, ...over })
      const republished = { broadcast: { ...rail("queued").broadcast, republishSince: 7 } }
      expect(selectRegistrationAddressWithheld(sent, republished, true)).toBe(false)
    }
  })

  it("withholds the address of a passkey that stores nothing until the deposits have loaded", () => {
    for (const over of [NON_DISCOVERABLE, NON_DISCOVERABLE_BACKUP]) {
      const sent = pendingRecord({ broadcast: true, ...over })
      expect(selectRegistrationAddressWithheld(sent, undefined, false)).toBe(true)
      expect(selectRegistrationAddressWithheld(sent, undefined, true)).toBe(false)
    }
    expect(selectRegistrationAddressWithheld(pendingRecord(BACKUP), undefined, false)).toBe(false)
  })
})
