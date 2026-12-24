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

const published = pendingRecord({ broadcast: true })
/** An address that is never broadcast: its predecessor spent the rail. */
const spent = pendingRecord({
  broadcast: false,
  replaced: { sipaAddress: published.sipaAddress, refunded: false, broadcastSpent: true },
})

describe("selectRegistrationAddressWithheld", () => {
  it.each<[string, Partial<PendingRegistrationRecord>]>([
    ["passkeys any authenticator returns", {}],
    ["a backup any authenticator returns", BACKUP],
    ["a backup that stores nothing", { backup: { ...BACKUP.backup, nonDiscoverable: true } }],
    ["a sign-up passkey that stores nothing", { nonDiscoverable: true }],
  ])("holding %s, withholds the address until its broadcast lands", (_, over) => {
    expect(
      selectRegistrationAddressWithheld(
        pendingRecord({ broadcast: false, ...over }),
        undefined,
        true,
        false,
      ),
    ).toBe(true)
    const sent = pendingRecord({ broadcast: true, ...over })
    for (const state of ["queued", "proving", "sent"] satisfies BroadcastState[])
      expect(selectRegistrationAddressWithheld(sent, rail(state), true, false)).toBe(true)
    expect(selectRegistrationAddressWithheld(sent, rail("landed"), true, false)).toBe(false)
  })

  it("offers an address an older build published, with no broadcast job", () => {
    expect(selectRegistrationAddressWithheld(published, undefined, true, false)).toBe(false)
    expect(selectRegistrationAddressWithheld(published, {}, true, false)).toBe(false)
  })

  it("waits on no broadcast for an address whose predecessor spent the rail", () => {
    expect(selectRegistrationAddressWithheld(spent, undefined, true, false)).toBe(false)
  })

  it.each<[string, Partial<PendingRegistrationRecord>, BroadcastState | undefined]>([
    ["its broadcast landed", {}, "landed"],
    ["an older build published it", {}, undefined],
    [
      "its predecessor spent the rail",
      { replaced: { sipaAddress: published.sipaAddress, refunded: false, broadcastSpent: true } },
      undefined,
    ],
  ])("never offers a retired address, though %s", (_, over, state) => {
    const retired = pendingRecord({ broadcast: true, retiredAt: 5, ...over })
    expect(selectRegistrationAddressWithheld(retired, state && rail(state), true, false)).toBe(true)
  })

  it("keeps offering an address whose broadcast landed once when the address is paid again", () => {
    const republished = { broadcast: { ...rail("queued").broadcast, republishSince: 7 } }
    expect(selectRegistrationAddressWithheld(published, republished, true, false)).toBe(false)
  })

  it.each<[string, PendingRegistrationRecord]>([
    ["a published address", published],
    ["an address whose predecessor spent the rail", spent],
  ])("withholds %s until the deposits have loaded", (_, record) => {
    expect(selectRegistrationAddressWithheld(record, undefined, false, false)).toBe(true)
    expect(selectRegistrationAddressWithheld(record, undefined, true, false)).toBe(false)
  })

  it.each<[string, PendingRegistrationRecord]>([
    ["its broadcast landed", published],
    ["its predecessor spent the rail", spent],
  ])("never offers an address the deployment is not known to mint, though %s", (_, record) => {
    expect(selectRegistrationAddressWithheld(record, rail("landed"), true, true)).toBe(true)
  })
})
