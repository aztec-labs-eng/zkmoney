import { beforeEach, describe, expect, it, vi } from "vitest"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { computeUniqueNoteHash, siloNoteHash } from "@aztec/stdlib/hash"

const ESCROW = 0xe5c0n
const CLASS_ID = new Fr(0xc1a55n)
const h = vi.hoisted(() => ({ registerEscrow: vi.fn() }))

vi.mock("../../src/services/paylink/paylinkVoucher", () => ({ registerEscrow: h.registerEscrow }))
vi.mock("@aztec/stdlib/contract", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@aztec/stdlib/contract")>()),
  getContractClassFromArtifact: async () => ({ id: CLASS_ID }),
}))

const {
  assertGoldenTicketNoteSettled,
  buildGoldenTicketWitness,
  finishGoldenTicketWitness,
  goldenTicketNullifier,
  GoldenTicketWitnessError,
  prepareGoldenTicketWitness,
} = await import("../../src/services/paylink/goldenTicket")
const { AztecAddress } = await import("@aztec/stdlib/aztec-address")

const AMOUNT = 3n * 10n ** 18n
const point = { x: new Fr(1n), y: new Fr(2n), isInfinite: false }
const keys = {
  publicKeys: {
    npkMHash: new Fr(3n),
    ivpkM: point,
    ovpkMHash: new Fr(4n),
    tpkMHash: new Fr(5n),
    mspkMHash: new Fr(6n),
    fbpkMHash: new Fr(7n),
  },
}
const dao = {
  noteNonce: new Fr(11n),
  noteHash: new Fr(12n),
  randomness: new Fr(13n),
  note: {
    items: [1n, 2n, AMOUNT << 128n, 4n, 5n, 6n, 0x70cn].map((v) => new Fr(v)),
  },
}

function deps(notes = [dao]) {
  const node = {
    getBlockNumber: vi.fn(async () => 42),
    getBlockData: vi.fn(async () => ({
      header: { state: { partial: { noteHashTree: { root: new Fr(0x7007n) } } } },
    })),
    getNoteHashMembershipWitness: vi.fn(async () => ({
      leafIndex: 9n,
      siblingPath: [new Fr(21n), new Fr(22n)],
    })),
  }
  return {
    wallet: { pxe: { debug: { getNotes: vi.fn(async () => notes) } }, node },
    contractService: { getArtifactForContract: async () => ({}) },
    node,
  }
}

const OWNER = EthAddress.fromString(`0x${"ab".repeat(20)}`)
const THRESHOLD = 2n * 10n ** 18n

describe("golden ticket witness, prepared before the owner is known", () => {
  beforeEach(() => {
    h.registerEscrow.mockReset()
    h.registerEscrow.mockResolvedValue({
      instance: { address: AztecAddress.fromBigIntUnsafe(ESCROW) },
      keys,
      artifact: {},
    })
  })

  it("reads the note, root and path without an owner, and the nullifier from the leaf alone", async () => {
    const d = deps()
    const prepared = await prepareGoldenTicketWitness(d as never, {} as never)
    const escrow = AztecAddress.fromBigIntUnsafe(ESCROW)
    const unique = await computeUniqueNoteHash(
      dao.noteNonce,
      await siloNoteHash(escrow, dao.noteHash),
    )
    expect(prepared.blockNumber).toBe(42)
    expect(prepared.root).toEqual(new Fr(0x7007n))
    expect(prepared.amount).toBe(AMOUNT)
    expect(prepared.uniqueNoteHash).toEqual(unique)
    expect(prepared.nullifier).toEqual(await goldenTicketNullifier(unique))
    expect(prepared.inputs).not.toHaveProperty("owner")
    expect(prepared.inputs).not.toHaveProperty("threshold")
    expect(d.node.getNoteHashMembershipWitness).toHaveBeenCalledWith(42, unique)
  })

  it("binds the owner and threshold at finish, matching a one-call build", async () => {
    const prepared = await prepareGoldenTicketWitness(deps() as never, {} as never)
    const finished = finishGoldenTicketWitness(prepared, { threshold: THRESHOLD, owner: OWNER })
    expect(finished.inputs).toMatchObject({
      owner: OWNER.toField().toString(),
      threshold: `0x${THRESHOLD.toString(16)}`,
      witness: { leaf_index: "0x9" },
      class_id: CLASS_ID.toString(),
    })
    expect(finished.publicInputs).toMatchObject({
      blockNumber: 42,
      threshold: THRESHOLD,
      owner: OWNER,
    })
    const built = await buildGoldenTicketWitness(deps() as never, {} as never, {
      threshold: THRESHOLD,
      owner: OWNER,
    })
    expect(built).toEqual(finished)
  })

  it("reads the root at a pinned block", async () => {
    const d = deps()
    const prepared = await prepareGoldenTicketWitness(d as never, {} as never, { blockNumber: 40 })
    expect(prepared.blockNumber).toBe(40)
    expect(d.node.getBlockNumber).not.toHaveBeenCalled()
    expect(d.node.getBlockData).toHaveBeenCalledWith(40)
  })

  it("throws the retryable witness error while the PXE has no note", async () => {
    await expect(prepareGoldenTicketWitness(deps([]) as never, {} as never)).rejects.toBeInstanceOf(
      GoldenTicketWitnessError,
    )
  })

  it("holds a prepared note settled only while the escrow still has that note", async () => {
    const prepared = await prepareGoldenTicketWitness(deps() as never, {} as never)
    await expect(
      assertGoldenTicketNoteSettled(deps() as never, {} as never, prepared),
    ).resolves.toBeUndefined()
    // Claimed or cancelled since: the PXE no longer lists it, though the old root still holds it.
    await expect(
      assertGoldenTicketNoteSettled(deps([]) as never, {} as never, prepared),
    ).rejects.toBeInstanceOf(GoldenTicketWitnessError)
    const other = { ...dao, noteNonce: new Fr(99n) }
    await expect(
      assertGoldenTicketNoteSettled(deps([other]) as never, {} as never, prepared),
    ).rejects.toBeInstanceOf(GoldenTicketWitnessError)
  })
})
