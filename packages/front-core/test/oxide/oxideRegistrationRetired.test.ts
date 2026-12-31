// @vitest-environment node
/** An address another deployment minted: the tick retires it, and the rebuild renews it or ends it. */

import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest"
import type { Address, Hex } from "viem"

import { WalletError } from "../../src/engine/errors"
import { makeRegistrationDepositSeeder } from "../../src/engine/registration/registrationDepositSeed"
import type { PendingRegistrationRecord } from "../../src/engine/registration/registrationRecord"
import type { RegistrationEvent } from "../../src/engine/registration/registrationTransition"
import {
  rebuildRegistrationBroadcast,
  resumeOxideRegistration,
} from "../../src/oxide/oxideRegistration"
import {
  DERIVATION,
  FEE_TOKEN,
  OWNER,
  SIPA,
  TICKET_TERMS,
  resumeDeps,
  signDeps,
} from "./oxideRegistrationFakes"

/** The address the record holds. The current deployment derives `SIPA` for it. */
const MOVED = "0x00000000000000000000000000000000000000b9" as Address
const TX = `0x${"ee".repeat(32)}` as Hex
const OWED = { kind: "registration", source: { type: "registration", account: OWNER } } as const

type Fakes = ReturnType<typeof resumeDeps>
const jobAt = async ({ sipaDeposits }: Fakes, address: string) =>
  (await sipaDeposits.get(address))?.broadcast

/** A published record at `MOVED`, whose deposit record another factory minted. */
function minted(elsewhere: boolean | undefined, over: Partial<PendingRegistrationRecord> = {}) {
  const fakes = resumeDeps({ sipaAddress: MOVED, ...over })
  fakes.deposits.mintedHere.mockResolvedValue(elsewhere === undefined ? undefined : !elsewhere)
  return fakes
}

describe("a tick on an address another factory minted", () => {
  it("retires it, and queues its landed broadcast again once it reads empty", async () => {
    const fakes = minted(true)
    await fakes.sipaDeposits.oweBroadcast(MOVED, OWED)
    await fakes.sipaDeposits.apply(MOVED, { type: "broadcastLanded" })

    expect((await resumeOxideRegistration(fakes.deps)).outcome).toBe("pending")
    expect(await fakes.at(MOVED)).toMatchObject({
      phase: "awaiting_deposit",
      retiredAt: expect.any(Number),
    })
    expect(await jobAt(fakes, MOVED)).toMatchObject({ ...OWED, state: "queued" })
  })

  it.each<[string, Partial<PendingRegistrationRecord>, (fakes: Fakes) => void]>([
    ["funds are at it", {}, ({ deposits }) => deposits.readBalance.mockResolvedValue(50n)],
    [
      "a deposit below the floor is at it",
      {},
      ({ deposits }) => deposits.readBalance.mockResolvedValue(3n),
    ],
    [
      "its balance is unread",
      {},
      ({ deposits }) => deposits.readBalance.mockRejectedValue(new Error("rpc")),
    ],
    ["funds left for it", { submittedFunding: { txHash: TX, at: 1 } }, () => {}],
    ["its tag is not settled", { broadcast: false }, () => {}],
  ])("retires it and owes no renewal while %s", async (_, over, arrange) => {
    const fakes = minted(true, over)
    arrange(fakes)

    expect((await resumeOxideRegistration(fakes.deps)).outcome).toBe("pending")
    expect((await fakes.at(MOVED))?.retiredAt).toEqual(expect.any(Number))
    expect(await jobAt(fakes, MOVED)).toBeUndefined()
  })

  it.each([
    ["this deployment's factory minted", false],
    ["no factory is on record for", undefined],
  ])("leaves an address %s as it is", async (_, elsewhere) => {
    const fakes = minted(elsewhere)

    await resumeOxideRegistration(fakes.deps)
    expect(await fakes.at(MOVED)).not.toHaveProperty("retiredAt")
    expect(await jobAt(fakes, MOVED)).toBeUndefined()
  })

  /** A forced tick that moves the record, with the keys of every record but one at `unread`. */
  async function forced(unread?: string) {
    const sign = signDeps()
    const owed: [string, unknown][] = []
    const fakes = resumeDeps(
      { sipaAddress: MOVED },
      {
        getSignDeps: async ({ sipaAddress }: PendingRegistrationRecord) =>
          sipaAddress === unread ? null : sign,
        oweBroadcast: async (record: PendingRegistrationRecord, opts: unknown) =>
          void owed.push([record.sipaAddress, opts]),
      },
    )
    fakes.deposits.mintedHere.mockResolvedValue(false)

    expect((await resumeOxideRegistration(fakes.deps, { force: true })).outcome).toBe("pending")
    expect(await fakes.at(MOVED)).toMatchObject({ phase: "replaced" })
    const moved = await fakes.at(SIPA)
    expect(moved).toMatchObject({ phase: "awaiting_deposit", broadcast: false })
    return { moved, owed, signDomain: sign.accountService.signDomain }
  }

  it("moves it on a forced tick, and signs one claim at the address it moved to", async () => {
    const { moved, owed, signDomain } = await forced()

    expect(signDomain).toHaveBeenCalledTimes(1)
    expect(moved?.retries).toBe(1)
    expect(owed).toEqual([
      [SIPA, { payload: expect.objectContaining({ sipaAddress: SIPA }), now: true }],
    ])
  })

  it("leaves the moved address's claim to the ledger while its keys cannot be read", async () => {
    const { owed, signDomain } = await forced(SIPA)

    expect(signDomain).not.toHaveBeenCalled()
    expect(owed).toEqual([[SIPA, { now: true }]])
  })
})

describe("rebuilding the broadcast of a record whose derivation moved", () => {
  let warn: MockInstance<typeof console.warn>
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {})
  })
  afterEach(() => warn.mockRestore())

  /** The keys' sign deps, seeding the deposit records of `fakes`. */
  const seeding = (fakes: Fakes) => ({
    ...signDeps(),
    seedSipaDeposit: makeRegistrationDepositSeeder(fakes.sipaDeposits, {
      feeToken: FEE_TOKEN,
      l1ChainId: 31337,
      networkId: "0xnet",
      now: () => 5,
    }),
  })

  // Only an address known to be empty moves: funds follow the address.
  it.each<[string, Partial<PendingRegistrationRecord>, (fakes: Fakes) => void, boolean]>([
    [
      "its address cannot be read",
      {},
      ({ deposits }) => deposits.readBalance.mockRejectedValue(new Error("rpc")),
      true,
    ],
    [
      "its address holds funds",
      {},
      ({ deposits }) => deposits.readBalance.mockResolvedValue(3n),
      true,
    ],
    ["a deposit was seen at it", { fundedAt: 1, phase: "funded" }, () => {}, true],
    ["its funding was stamped", { fundingTxHash: TX }, () => {}, true],
    ["funds left for it", { submittedFunding: { txHash: TX, at: 1 } }, () => {}, true],
    ["its link's claim burned to it", { terms: TICKET_TERMS }, () => {}, true],
    [
      "the rail saw its sweep",
      {},
      ({ deposits }) => deposits.readSweeps.mockResolvedValue([{ txHash: TX }]),
      true,
    ],
    // A swept address registered the name: it is not retired.
    ["it was swept", { sweptAt: 1, phase: "funded" }, () => {}, false],
  ])("ends it where it is while %s", async (_, over, arrange, stamped) => {
    const fakes = resumeDeps({ sipaAddress: MOVED, ...over })
    arrange(fakes)
    const sign = seeding(fakes)

    expect(await rebuildRegistrationBroadcast(fakes.deps, fakes.record, sign)).toEqual({
      kind: "retired",
    })
    const kept = await fakes.at(MOVED)
    expect(kept).toMatchObject({ phase: fakes.record.phase, retries: 0 })
    expect(kept?.retiredAt !== undefined).toBe(stamped)
    expect(await fakes.at(SIPA)).toBeNull()
    expect(sign.accountService.signDomain).not.toHaveBeenCalled()
  })

  it.each<[string, Partial<PendingRegistrationRecord>, boolean]>([
    ["a published one, owing its broadcast", {}, true],
    ["one whose tag is not settled, owing none", { broadcast: false }, false],
  ])("moves an empty one to the address the deployment derives: %s", async (_, over, owes) => {
    const fakes = resumeDeps({ sipaAddress: MOVED, ...over })
    const sign = seeding(fakes)

    const result = await rebuildRegistrationBroadcast(fakes.deps, fakes.record, sign)
    const renewed = await fakes.at(SIPA)
    expect(result).toEqual({ kind: "renewed", record: renewed })
    expect(renewed).toMatchObject({ phase: "awaiting_deposit", broadcast: false, retries: 0 })
    expect(await fakes.at(MOVED)).toMatchObject({
      phase: "replaced",
      endTime: expect.any(Number),
      retiredAt: expect.any(Number),
    })
    // The address's claim inputs are on its deposit record before anything can pay it.
    const deposit = await fakes.sipaDeposits.get(SIPA)
    expect(deposit).toMatchObject({
      messageSecret: DERIVATION.sharedSecretSalt,
      recipientHash: DERIVATION.recipientCommitment,
      origin: DERIVATION.origin,
    })
    if (owes) expect(deposit?.broadcast).toMatchObject({ ...OWED, state: "queued" })
    else expect(deposit?.broadcast).toBeUndefined()
    expect(sign.accountService.signDomain).not.toHaveBeenCalled()
  })

  it.each<[string, RegistrationEvent, unknown]>([
    [
      "is paid, which stays open for its recovery",
      { type: "fundingSubmitted", tx: { txHash: TX, at: 1 } },
      { kind: "retired" },
    ],
    ["closes", { type: "abandoned" }, { kind: "closed", outcome: "failed" }],
  ])("moves nothing from an address that %s while the rebuild runs", async (_, event, result) => {
    const fakes = resumeDeps({ sipaAddress: MOVED })
    const sign = {
      ...seeding(fakes),
      factoryAccepted: async () => void (await fakes.registrations.apply(MOVED, event)),
    }

    expect(await rebuildRegistrationBroadcast(fakes.deps, fakes.record, sign)).toEqual(result)
    expect((await fakes.at(MOVED))?.phase).not.toBe("replaced")
    expect(await fakes.at(SIPA)).toBeNull()
  })

  it("moves nothing while the live controller does not sweep from the deployment's factory", async () => {
    const fakes = resumeDeps({ sipaAddress: MOVED })
    const sign = {
      ...seeding(fakes),
      factoryAccepted: async () => {
        throw new WalletError("registration.deploymentMoving", "controller moved first")
      },
    }

    await expect(
      rebuildRegistrationBroadcast(fakes.deps, fakes.record, sign),
    ).rejects.toMatchObject({ code: "registration.deploymentMoving" })
    expect(await fakes.at(MOVED)).toMatchObject({
      phase: "awaiting_deposit",
      retiredAt: expect.any(Number),
    })
    expect(await fakes.at(SIPA)).toBeNull()
    expect(await fakes.sipaDeposits.get(SIPA)).toBeUndefined()
  })
})
