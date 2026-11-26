// @vitest-environment node
/**
 * Add-passkey SIPAs (a backup passkey rotation's funding): their event reads as a registration
 * until the clone of a SIPA set's add-passkey factory is swept, and a stray deposit is filed by the
 * factory that vouches for it.
 */
import { describe, expect, it } from "vitest"
import type { Address, Hex } from "viem"
import { sipaCursorKey } from "../../../src/engine/deposits/sipaDeposits"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  ADD_PASSKEY_FACTORY,
  ADD_PASSKEY_IMPL,
  DAI,
  DAI_ROW,
  DEPOSIT_FACTORY,
  FEE,
  L2_TOKEN,
  pipelineWorld,
  PORTAL,
  RECIPIENT,
  REGISTRATION_IMPL,
  salt,
  TABLE,
  TUPLE,
  type PipelineWorld,
} from "./world"

const ONE = 10n ** 18n
const ADD_PASSKEY_HASH = `0x${"88".repeat(32)}` as Hex
/** An earlier SIPA set's add-passkey factory and the implementation it clones. */
const EARLIER_FACTORY = "0x0000000000000000000000000000000000000fa5" as Address
const EARLIER_IMPL = "0x0000000000000000000000000000000000000c04" as Address
const FORGER = "0x00000000000000000000000000000000000000ff" as Address

const WITH_EARLIER: OxideEnvTuple = {
  ...TUPLE,
  priorSipaGenerations: [
    {
      depositSIPAFactory: DEPOSIT_FACTORY,
      addPasskeySIPAFactory: EARLIER_FACTORY,
      forwardingTable: TABLE,
    },
  ],
}

/** The earlier add-passkey factory on the chain, and in the deployment's SIPA sets. */
function earlierFactory(w: PipelineWorld) {
  w.l1.contract(EARLIER_FACTORY, "factory").implementation = EARLIER_IMPL
  for (const t of [DAI_ROW.token, ...DAI_ROW.swapped])
    w.l1.row(t.address, EARLIER_FACTORY, { portal: PORTAL, sweepTip: FEE })
  w.useTuple(WITH_EARLIER)
}

/**
 * One add-passkey event, and the addresses it can resolve to. `earlier` is the address under the
 * earlier factory, which the deployment lists only when `withEarlier` is set.
 */
async function addPasskey(w: PipelineWorld, withEarlier = false) {
  if (withEarlier) earlierFactory(w)
  const registration = await w.announced(1, {
    intentHash: ADD_PASSKEY_HASH,
    implementation: REGISTRATION_IMPL,
  })
  const clone = await w.derive(salt(1), {
    intentHash: ADD_PASSKEY_HASH,
    implementation: ADD_PASSKEY_IMPL,
  })
  const earlier = await w.derive(salt(1), {
    intentHash: ADD_PASSKEY_HASH,
    implementation: EARLIER_IMPL,
    sipaFactory: EARLIER_FACTORY,
  })
  return { registration, clone, earlier }
}

const swept = (w: PipelineWorld, sipa: { address: Address; commitment: Hex }, index = 5n) => {
  w.pay(sipa.address, ONE)
  return w.sweep(sipa, index)
}

const ADD_PASSKEY_FACTORIES = [ADD_PASSKEY_FACTORY, EARLIER_FACTORY].map((a) => a.toLowerCase())
/** A read of an add-passkey factory's implementation. */
const factoryRead = (c: { fn?: string; to?: string }) =>
  c.fn === "IMPLEMENTATION" && ADD_PASSKEY_FACTORIES.includes(c.to ?? "")

/** The add-passkey factories' implementations cannot be read. */
const factoriesDown = (w: PipelineWorld) => {
  w.l1.failing = factoryRead
}

describe("add-passkey SIPAs", () => {
  it("stores a swept add-passkey SIPA at its clone, prices it on the add-passkey row and claims it with its message key", async () => {
    const w = await pipelineWorld()
    const { registration, clone } = await addPasskey(w)
    const { key } = swept(w, clone)
    const factories: string[] = []
    w.l1.reverts = (_t, fn, args) =>
      void (fn === "rowFor" && factories.push(String(args[1]).toLowerCase())) as never

    const { claimed } = await w.pass()

    expect(claimed).toMatchObject({ claimed: 1, failed: 0 })
    expect(await w.get(registration.address)).toBeUndefined()
    expect(await w.get(clone.address)).toMatchObject({
      intent: "add-passkey",
      phase: "claimed",
      replayed: true,
      origin: expect.objectContaining({ implementation: ADD_PASSKEY_IMPL }),
      sweeps: [expect.objectContaining({ inboxIndex: "5", messageKey: key })],
    })
    expect(factories).toContain(ADD_PASSKEY_FACTORY.toLowerCase())
  })

  it("reads the add-passkey factories once a pass, and none for plain deposits", async () => {
    const w = await pipelineWorld()
    const { clone } = await addPasskey(w)
    swept(w, clone)
    await w.scan()
    expect(w.l1.calls.filter(factoryRead)).toHaveLength(1)

    const plain = await pipelineWorld()
    swept(plain, await plain.announced(1))
    await plain.pass()
    expect(plain.l1.calls.filter(factoryRead)).toHaveLength(0)
    expect((await plain.records())[0]).toMatchObject({ phase: "claimed" })
  })

  it("reads an add-passkey event as a registration until its clone is swept, then moves it", async () => {
    const w = await pipelineWorld()
    const { registration, clone } = await addPasskey(w)
    await w.scan()
    expect(await w.get(registration.address)).toMatchObject({
      intent: "registration",
      replayed: true,
    })
    expect(await w.get(clone.address)).toBeUndefined()

    w.l1.head += 10n
    swept(w, clone)
    await w.pass()

    expect(await w.get(registration.address)).toBeUndefined()
    expect(await w.get(clone.address)).toMatchObject({ intent: "add-passkey", phase: "claimed" })
  })

  it("resolves an event as a registration when the add-passkey factories cannot be read, and re-reads its window once they can", async () => {
    const w = await pipelineWorld()
    const { registration, clone } = await addPasskey(w)
    swept(w, clone)
    const plain = await w.announced(2)
    swept(w, plain, 6n)
    factoriesDown(w)

    expect((await w.pass()).claimed).toMatchObject({ claimed: 1, failed: 0 })
    expect(await w.get(plain.address)).toMatchObject({ phase: "claimed" })
    expect(await w.get(registration.address)).toMatchObject({
      intent: "registration",
      observedFrom: w.l1.head.toString(),
      rescanFrom: (w.l1.head - 100_000n).toString(),
    })
    expect(await w.get(clone.address)).toBeUndefined()

    w.l1.failing = () => false
    w.l1.head += 10n
    expect((await w.pass()).claimed).toMatchObject({ claimed: 1, failed: 0 })
    expect(await w.get(registration.address)).toBeUndefined()
    expect(await w.get(clone.address)).toMatchObject({ intent: "add-passkey", phase: "claimed" })
  })

  it("reads failing add-passkey factories once a pass, however many events need them", async () => {
    const w = await pipelineWorld()
    const a = await addPasskey(w)
    const b = await w.announced(2, {
      intentHash: `0x${"99".repeat(32)}`,
      implementation: REGISTRATION_IMPL,
    })
    factoriesDown(w)

    expect(await w.scan()).toMatchObject({ failed: 0, complete: false })
    expect(w.l1.calls.filter(factoryRead)).toHaveLength(1)
    for (const address of [a.registration.address, b.address])
      expect(await w.get(address)).toMatchObject({
        intent: "registration",
        rescanFrom: (w.l1.head - 100_000n).toString(),
      })
  })

  it("fails only the event of a recorded user operation no add-passkey factory derives", async () => {
    const w = await pipelineWorld()
    const { earlier } = await addPasskey(w)
    await w.saved(earlier, { phase: "broadcast", intent: "add-passkey", amount: "0" })
    const plain = await w.announced(2)
    swept(w, plain, 6n)

    const { scanned, claimed } = await w.pass()

    expect(scanned.failed).toBe(1)
    expect(claimed.claimed).toBe(1)
    expect((await w.get(earlier.address))?.origin).toBeUndefined()
    expect(await w.get(plain.address)).toMatchObject({ phase: "claimed" })
  })

  it("lands a rotation prepared under an earlier add-passkey factory at that factory's clone", async () => {
    const w = await pipelineWorld()
    const { registration, clone, earlier } = await addPasskey(w, true)
    swept(w, earlier)

    await w.pass()

    expect(await w.get(earlier.address)).toMatchObject({
      intent: "add-passkey",
      phase: "claimed",
      origin: expect.objectContaining({
        sipaFactory: EARLIER_FACTORY,
        implementation: EARLIER_IMPL,
      }),
    })
    expect(await w.get(clone.address)).toBeUndefined()
    expect(await w.get(registration.address)).toBeUndefined()
  })

  it("records and claims every swept add-passkey clone of one intent, not only the current factory's", async () => {
    const w = await pipelineWorld()
    const { registration, clone, earlier } = await addPasskey(w, true)
    swept(w, clone)
    swept(w, earlier, 6n)

    const { claimed } = await w.pass()

    expect(claimed).toMatchObject({ claimed: 2, failed: 0 })
    for (const [sipa, implementation] of [
      [clone, ADD_PASSKEY_IMPL],
      [earlier, EARLIER_IMPL],
    ] as const)
      expect(await w.get(sipa.address)).toMatchObject({
        intent: "add-passkey",
        phase: "claimed",
        origin: expect.objectContaining({ implementation }),
      })
    expect(await w.get(registration.address)).toBeUndefined()
  })

  it("scans a swept clone whose record has no salt yet, which no plan of its own reads", async () => {
    const w = await pipelineWorld()
    const { clone, earlier } = await addPasskey(w, true)
    await w.saved(earlier, {
      phase: "sweeping",
      replayed: true,
      amount: "0",
      messageSecret: "",
      startTime: 1,
    })
    swept(w, clone)
    swept(w, earlier, 6n)

    const { scanned, claimed } = await w.pass()

    // The event's clone is new and the recorded one was sweeping: both were in flight.
    expect(scanned.active).toBe(2)
    expect(claimed).toMatchObject({ claimed: 2, failed: 0 })
    expect(await w.get(earlier.address)).toMatchObject({
      intent: "add-passkey",
      phase: "claimed",
      messageSecret: salt(1).toString(),
      origin: expect.objectContaining({ implementation: EARLIER_IMPL }),
    })
  })

  it("leaves a swept clone recorded under another account to that account", async () => {
    const w = await pipelineWorld()
    const { clone, earlier } = await addPasskey(w, true)
    await w.saved(earlier, {
      phase: "broadcast",
      replayed: true,
      amount: "0",
      messageSecret: "",
      recipientL2Address: `0x${"09".repeat(32)}`,
    })
    const theirs = await w.get(earlier.address)
    swept(w, clone)
    swept(w, earlier, 6n)

    expect((await w.pass()).claimed).toMatchObject({ claimed: 1, failed: 0 })
    expect(await w.get(earlier.address)).toEqual(theirs)
  })

  it("scans a clone once when a misfiled record and the clone's own record both pin the event", async () => {
    const w = await pipelineWorld()
    const { registration, clone } = await addPasskey(w)
    await w.saved(registration, {
      phase: "broadcast",
      replayed: true,
      amount: "0",
      intent: "registration",
    })
    await w.saved(clone, { phase: "broadcast", replayed: true, amount: "0", intent: "add-passkey" })
    swept(w, clone)

    expect((await w.pass()).claimed).toMatchObject({ claimed: 1, failed: 0 })
    expect(await w.get(registration.address)).toBeUndefined()
    expect(await w.get(clone.address)).toMatchObject({ intent: "add-passkey", phase: "claimed" })
  })

  it("backfills a clone first recorded under a cursor window before it rides the cursor", async () => {
    const w = await pipelineWorld()
    await w.db.write(async (tx) =>
      tx.put(sipaCursorKey(PORTAL, RECIPIENT.toString()), String(w.l1.head - 500n)),
    )
    const { registration, clone } = await addPasskey(w)
    await w.saved(registration, {
      phase: "broadcast",
      replayed: true,
      intent: "registration",
      amount: "0",
      observedFrom: (w.l1.head - 1_000n).toString(),
    })
    swept(w, clone)

    expect((await w.pass()).claimed).toMatchObject({ claimed: 1, failed: 0 })
    expect(await w.get(registration.address)).toBeUndefined()
    expect((await w.get(clone.address))?.observedFrom).toBeUndefined()

    w.l1.head += 10n
    await w.scan()
    expect(w.l1.calls.some((c) => c.range?.[0] === w.l1.head - 100_000n)).toBe(true)
    expect(await w.get(clone.address)).toMatchObject({ observedFrom: w.l1.head.toString() })
  })

  it("keeps an event whose swept clone sits under no listed add-passkey factory a registration", async () => {
    const w = await pipelineWorld()
    const { registration, earlier } = await addPasskey(w)
    swept(w, earlier)

    await w.pass()

    expect(await w.get(registration.address)).toMatchObject({ intent: "registration" })
    expect(await w.get(earlier.address)).toBeUndefined()
  })

  it.each([
    ["user operation first", true],
    ["deposit first", false],
  ])(
    "keeps an add-passkey SIPA and a deposit SIPA sharing its salt apart, %s, across passes",
    async (_, first) => {
      const w = await pipelineWorld()
      const deposit = await w.derive(salt(1))
      const emitDeposit = () =>
        w.l2.emit(L2_TOKEN, RECIPIENT, { salt: deposit.salt, intentHash: deposit.intentHash })
      if (!first) emitDeposit()
      const { clone } = await addPasskey(w)
      if (first) emitDeposit()
      swept(w, clone)

      await w.pass()
      w.l1.head += 10n
      await w.pass()

      expect((await w.records()).map((r) => r.sipaAddress.toLowerCase()).sort()).toEqual(
        [deposit.address, clone.address].map((a) => a.toLowerCase()).sort(),
      )
      expect(await w.get(clone.address)).toMatchObject({ intent: "add-passkey" })
      expect((await w.get(deposit.address))?.intent).toBeUndefined()
    },
  )

  it("leaves a funded registration alone and reads no add-passkey factory for it", async () => {
    const w = await pipelineWorld()
    const { registration, clone } = await addPasskey(w)
    await w.saved(registration, {
      phase: "claimed",
      intent: "registration",
      amount: "5",
      inboxIndex: "1",
      endTime: 1,
    })
    swept(w, clone)

    await w.pass()

    expect(w.l1.calls.filter(factoryRead)).toHaveLength(0)
    expect(await w.get(registration.address)).toMatchObject({
      intent: "registration",
      phase: "claimed",
    })
    expect(await w.get(clone.address)).toBeUndefined()
  })

  it("keeps stray funds at a misfiled address and gives the user operation its own record", async () => {
    const w = await pipelineWorld()
    const { registration, clone } = await addPasskey(w)
    await w.saved(registration, {
      phase: "recoverable",
      replayed: true,
      intent: "registration",
      amount: "0.000001",
    })
    w.l1.setBalance(registration.address, DAI, 10n ** 12n)
    swept(w, clone)

    await w.pass()
    w.l1.head += 10n
    await w.pass()

    expect(await w.get(registration.address)).toMatchObject({
      intent: "registration",
      amount: "0.000001",
    })
    expect(await w.get(clone.address)).toMatchObject({
      intent: "add-passkey",
      phase: "claimed",
      origin: expect.objectContaining({ implementation: ADD_PASSKEY_IMPL }),
    })
  })
})

describe("strays", () => {
  /**
   * A deposit to the event's commitment from a clone no plan tracks: the current add-passkey
   * factory vouches for it, under an implementation the scan does not derive it with.
   */
  async function stray(w: PipelineWorld, opts: { forger?: boolean } = {}) {
    const op = await addPasskey(w)
    w.pay(op.earlier.address, ONE)
    w.l1.sweep({
      sipa: op.earlier.address,
      token: DAI,
      gross: ONE,
      credit: ONE / 2n,
      index: 3n,
      commitment: op.earlier.commitment,
      portal: PORTAL,
      block: w.l1.head - 5n,
      alsoEmitted: opts.forger ? [FORGER] : [],
    })
    return op
  }

  it("files an adopted stray by the factory that vouches for it, while the factories' implementations are unread", async () => {
    const w = await pipelineWorld()
    factoriesDown(w)
    const { earlier } = await stray(w)
    w.l1.factory(ADD_PASSKEY_FACTORY).sipas.add(earlier.address.toLowerCase())

    expect(await w.scan()).toMatchObject({ failed: 0, complete: false })
    expect(await w.get(earlier.address)).toMatchObject({
      intent: "add-passkey",
      messageSecret: salt(1).toString(),
      replayed: true,
    })
  })

  it("leaves a stray no factory answered for to the next pass", async () => {
    const w = await pipelineWorld()
    const { earlier } = await stray(w)
    w.l1.factory(ADD_PASSKEY_FACTORY).sipas.add(earlier.address.toLowerCase())
    let failures = 1
    w.l1.failing = (c) => c.fn === "isSIPA" && failures-- > 0

    expect(await w.scan()).toMatchObject({ failed: 0 })
    expect(await w.get(earlier.address)).toBeUndefined()
    w.l1.head += 1n
    expect(await w.scan()).toMatchObject({ failed: 0 })
    expect(await w.get(earlier.address)).toMatchObject({ intent: "add-passkey" })
  })

  it("adopts the stray's clone the factory vouches for, past a forged sweep log ahead of it", async () => {
    const w = await pipelineWorld()
    const { earlier } = await stray(w, { forger: true })
    w.l1.factory(ADD_PASSKEY_FACTORY).sipas.add(earlier.address.toLowerCase())

    expect(await w.scan()).toMatchObject({ failed: 0 })
    expect(await w.get(FORGER)).toBeUndefined()
    expect(await w.get(earlier.address)).toMatchObject({
      intent: "add-passkey",
      messageSecret: salt(1).toString(),
      replayed: true,
    })
  })

  it("claims an adopted stray under the factory whose implementation its clone runs", async () => {
    const w = await pipelineWorld()
    const { earlier } = await addPasskey(w, true)
    // As adoption files it: the factory's intent, no origin.
    await w.saved(earlier, { phase: "broadcast", intent: "add-passkey", amount: "0" })
    w.l1.cloneImplementation.set(earlier.address.toLowerCase(), EARLIER_IMPL)
    swept(w, earlier)

    expect((await w.pass()).claimed).toMatchObject({ claimed: 1, failed: 0 })
    expect(await w.get(earlier.address)).toMatchObject({
      phase: "claimed",
      intent: "add-passkey",
      origin: expect.objectContaining({
        sipaFactory: EARLIER_FACTORY,
        implementation: EARLIER_IMPL,
      }),
    })
  })

  it("follows a recorded add-passkey's origin without reading the add-passkey factories", async () => {
    const w = await pipelineWorld()
    const { earlier } = await addPasskey(w)
    await w.saved(earlier, {
      phase: "broadcast",
      intent: "add-passkey",
      amount: "0",
      origin: {
        protocol: "account",
        sipaFactory: EARLIER_FACTORY,
        implementation: EARLIER_IMPL,
        forwardingTable: TABLE,
      } as never,
    })
    swept(w, earlier)

    expect((await w.pass()).claimed).toMatchObject({ claimed: 1, failed: 0 })
    expect(w.l1.calls.filter(factoryRead)).toHaveLength(0)
  })

  it("backfills a recorded add-passkey's origin from the add-passkey factory that derives it", async () => {
    const w = await pipelineWorld()
    const { earlier } = await addPasskey(w, true)
    await w.saved(earlier, { phase: "broadcast", intent: "add-passkey", amount: "0" })

    await w.scan()

    expect(await w.get(earlier.address)).toMatchObject({
      intent: "add-passkey",
      origin: expect.objectContaining({ implementation: EARLIER_IMPL }),
    })
  })
})
