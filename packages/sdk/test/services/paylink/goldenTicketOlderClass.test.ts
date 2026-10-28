/**
 * A golden ticket for a link made under an older paylink class, with the real circuit: the wallet's
 * pair carries the link's own class, the witness solves, and the account-service's own public inputs
 * and verifier accept the proof against the pinned key. A synthetic note tree stands in for the chain.
 */
import { mkdirSync, readFileSync, writeFileSync } from "fs"
import { dirname, resolve } from "path"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Barretenberg, UltraHonkBackend } from "@aztec-foundation/bb.js"
import { DomainSeparator, NOTE_HASH_TREE_HEIGHT } from "@aztec-labs/constants"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { Noir, type CompiledCircuit } from "@aztec-foundation/noir-noir_js"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import {
  type ContractInstanceWithAddress,
  getContractClassFromArtifact,
} from "@aztec-labs/stdlib/contract"
import { computeMerkleHash, computeUniqueNoteHash, siloNoteHash } from "@aztec-labs/stdlib/hash"
import { type ContractName, DEFAULT_CONTRACTS, getHardcodedArtifact } from "@obsidion/contracts"
import type { Hex } from "viem"
import {
  acceptedClassIds,
  goldenTicketPublicInputs,
  verifyGoldenTicketProof,
} from "../../../../backend/account-service/src/goldenTicket/verifier.js"

const h = vi.hoisted(() => ({ escrows: new Map<string, unknown>() }))
vi.mock("../../../src/services/paylink/claim/paylinkVoucher", () => ({
  registerEscrow: async (_deps: unknown, params: { classId: Fr }) =>
    h.escrows.get(params.classId.toString()),
}))

const {
  finishGoldenTicketWitness,
  goldenTicketPublicInputVector,
  PAYLINK_NOTE_STORAGE_SLOT,
  prepareGoldenTicketWitness,
} = await import("../../../src/services/paylink/goldenTicket")
const { escrowInstancesForClasses, paylinkEscrowInstance } = await import(
  "../../../src/services/paylink/escrow/paylinkEscrow"
)
const { derivePaylinkKeys } = await import("../../../src/services/paylink/escrow/paylinkKeys")

const CIRCUIT_PATH = resolve(
  __dirname,
  "../../../../contracts/src/artifacts/target/golden_ticket/golden_ticket.json",
)
// The account-service fixture's bootstrap subject (private key 0x42…42).
const OWNER = EthAddress.fromString("0x17c5185167401ed00cf5f5b2fc97d9bbfdb7d025")
const TOKEN = AztecAddress.fromBigIntUnsafe(0x70ce0n)
const AMOUNT = 10n ** 18n
const THRESHOLD = AMOUNT / 2n
const BLOCK = 7
/** A PaylinkDirect class from before the current one, as a reviewed manifest would list it. */
const OLDER_DIRECT = Fr.fromHexString(`0x${"1d".repeat(32)}`)

const hex = (f: Fr) => f.toString() as Hex
const contractService = {
  getArtifactForContract: (name: ContractName) => getHardcodedArtifact(name),
  getKnownClassIds: async (name: ContractName) =>
    name === DEFAULT_CONTRACTS.paylinkDirect ? [hex(OLDER_DIRECT)] : [],
}

interface Leaf {
  escrow: ContractInstanceWithAddress
  keys: Awaited<ReturnType<typeof derivePaylinkKeys>>
  note: { noteNonce: Fr; noteHash: Fr; randomness: Fr; note: { items: Fr[] } }
  unique: Fr
}

/** A settled paylink note of `AMOUNT` in `TOKEN`, held by `escrow`. */
async function leafFor(
  escrow: ContractInstanceWithAddress,
  keys: Leaf["keys"],
  seed: bigint,
): Promise<Leaf> {
  const items = [seed, seed + 1n, AMOUNT << 128n, 0n, seed + 2n, seed + 3n, TOKEN.toBigInt()].map(
    (v) => new Fr(v),
  )
  const randomness = new Fr(seed + 4n)
  const noteNonce = new Fr(seed + 5n)
  const noteHash = await poseidon2HashWithSeparator(
    [new Fr(PAYLINK_NOTE_STORAGE_SLOT), ...items, escrow.address.toField(), randomness],
    DomainSeparator.NOTE_HASH,
  )
  const unique = await computeUniqueNoteHash(
    noteNonce,
    await siloNoteHash(escrow.address, noteHash),
  )
  return { escrow, keys, note: { noteNonce, noteHash, randomness, note: { items } }, unique }
}

/** Two leaves side by side at indices 0 and 1, every other subtree empty. */
async function twoLeafTree(leaves: [Fr, Fr]) {
  const empty = [Fr.ZERO]
  for (let i = 1; i < NOTE_HASH_TREE_HEIGHT; i++) {
    empty.push(await computeMerkleHash(empty[i - 1]!, empty[i - 1]!))
  }
  let root = await computeMerkleHash(leaves[0], leaves[1])
  for (const sibling of empty.slice(1)) root = await computeMerkleHash(root, sibling)
  const path = (i: 0 | 1) => [leaves[1 - i]!, ...empty.slice(1)]
  return { root, path }
}

describe("golden ticket for a link under an older paylink class (real circuit)", () => {
  let circuit: CompiledCircuit
  let api: Barretenberg
  let current: [Fr, Fr]
  let olderLink: Leaf
  let currentLink: Leaf
  let tree: Awaited<ReturnType<typeof twoLeafTree>>

  /** The wallet's witness for a direct link, read through stubbed PXE and node. */
  const ticketFor = async (leaf: Leaf) => {
    const index = leaf === currentLink ? 0 : 1
    const wallet = {
      pxe: { debug: { getNotes: async () => [leaf.note] } },
      node: {
        getBlockNumber: async () => BLOCK,
        getBlockData: async () => ({
          header: { state: { partial: { noteHashTree: { root: tree.root } } } },
        }),
        getNoteHashMembershipWitness: async () => ({
          leafIndex: BigInt(index),
          siblingPath: tree.path(index),
        }),
      },
    }
    const link = {
      paylinkType: DEFAULT_CONTRACTS.paylinkDirect,
      classId: leaf.escrow.currentContractClassId,
    }
    const prepared = await prepareGoldenTicketWitness(
      { wallet, contractService } as never,
      link as never,
    )
    return finishGoldenTicketWitness(prepared, { threshold: THRESHOLD, owner: OWNER })
  }

  const prove = async (inputs: Record<string, unknown>) => {
    const { witness } = await new Noir(circuit).execute(inputs as never)
    return new UltraHonkBackend(circuit.bytecode, api).generateProof(witness)
  }

  const service = () => ({
    config: {
      threshold: THRESHOLD,
      token: hex(TOKEN.toField()),
      classIds: [hex(current[0]), hex(current[1])] as [Hex, Hex],
    },
    reviewed: async (name: string) => (name === "PaylinkDirect" ? [hex(OLDER_DIRECT)] : []),
  })

  beforeAll(async () => {
    circuit = JSON.parse(readFileSync(CIRCUIT_PATH, "utf-8")) as CompiledCircuit
    const id = async (name: "paylinkDirect" | "paylinkEmail") =>
      (await getContractClassFromArtifact(await getHardcodedArtifact(name))).id
    current = [await id("paylinkDirect"), await id("paylinkEmail")]
    expect(current[0].equals(OLDER_DIRECT)).toBe(false)

    const keys = await derivePaylinkKeys({
      secretKey: new Fr(0x5ec7e7n),
      fallbackKeyHash: new Fr(9n),
    })
    const base = await paylinkEscrowInstance(
      contractService,
      "direct",
      keys.secretKey,
      keys.fallbackKeyHash,
    )
    const [currentEscrow, olderEscrow] = await escrowInstancesForClasses(base, [hex(OLDER_DIRECT)])
    currentLink = await leafFor(currentEscrow!, keys, 100n)
    olderLink = await leafFor(olderEscrow!, keys, 200n)
    tree = await twoLeafTree([currentLink.unique, olderLink.unique])
    for (const leaf of [currentLink, olderLink]) {
      h.escrows.set(leaf.escrow.currentContractClassId.toString(), {
        instance: leaf.escrow,
        keys: leaf.keys,
        artifact: {},
      })
    }
    api = await Barretenberg.new({ threads: 1 })
  }, 300_000)

  afterAll(async () => {
    await api?.destroy()
  })

  const proofs: Record<string, { proof: Uint8Array; nullifier: Fr; classIds: Fr[] }> = {}

  it("fails the current pair at the circuit's class check", async () => {
    const ticket = await ticketFor(olderLink)
    await expect(
      new Noir(circuit).execute({ ...ticket.inputs, class_ids: current.map(hex) } as never),
    ).rejects.toThrow(/escrow class is not a paylink/)
  }, 120_000)

  it("proves a note only under its own class, so a pair never mints it a second nullifier", async () => {
    const ticket = await ticketFor(olderLink)
    const asCurrent = { ...ticket.inputs, class_ids: current.map(hex), class_id: hex(current[0]) }
    await expect(new Noir(circuit).execute(asCurrent as never)).rejects.toThrow(
      /paylink note is not under the root/,
    )
  }, 120_000)

  it("solves with the link's own class in the direct slot, and the service verifies it", async () => {
    const ticket = await ticketFor(olderLink)
    expect(ticket.publicInputs.classIds).toEqual([OLDER_DIRECT, current[1]])
    const proof = await prove(ticket.inputs)
    expect(proof.publicInputs).toEqual(
      goldenTicketPublicInputVector(ticket.publicInputs, ticket.nullifier).map(hex),
    )

    const { config, reviewed } = service()
    const requested = ticket.publicInputs.classIds.map(hex) as [Hex, Hex]
    const classIds = await acceptedClassIds(config, reviewed, requested)
    const claim = {
      root: hex(tree.root),
      owner: OWNER.toString(),
      nullifier: hex(ticket.nullifier),
    }
    const publicInputs = goldenTicketPublicInputs(config, { ...claim, classIds })
    expect(publicInputs).toEqual(proof.publicInputs)
    const proofHex = `0x${Buffer.from(proof.proof).toString("hex")}` as Hex
    expect(await verifyGoldenTicketProof(proofHex, publicInputs)).toBe(true)
    // The same proof is no ticket under the current pair: it proves only the class it was made for.
    const underCurrent = goldenTicketPublicInputs(config, { ...claim, classIds: config.classIds })
    expect(await verifyGoldenTicketProof(proofHex, underCurrent)).toBe(false)
    proofs.olderDirect = {
      proof: proof.proof,
      nullifier: ticket.nullifier,
      classIds: requested.map(Fr.fromHexString),
    }
  }, 300_000)

  it("leaves a current-class link on the current pair, which the service takes with no pair named", async () => {
    const ticket = await ticketFor(currentLink)
    expect(ticket.publicInputs.classIds).toEqual(current)
    const proof = await prove(ticket.inputs)
    const { config, reviewed } = service()
    const classIds = await acceptedClassIds(config, reviewed, undefined)
    const publicInputs = goldenTicketPublicInputs(config, {
      root: hex(tree.root),
      owner: OWNER.toString(),
      nullifier: hex(ticket.nullifier),
      classIds,
    })
    expect(publicInputs).toEqual(proof.publicInputs)
    const proofHex = `0x${Buffer.from(proof.proof).toString("hex")}` as Hex
    expect(await verifyGoldenTicketProof(proofHex, publicInputs)).toBe(true)
    proofs.current = { proof: proof.proof, nullifier: ticket.nullifier, classIds: current }

    // Opt-in dump for the account-service route test: GOLDEN_TICKET_PAIRS_FIXTURE_OUT=<path>.
    const out = process.env.GOLDEN_TICKET_PAIRS_FIXTURE_OUT
    if (out) {
      const entry = (p: (typeof proofs)[string]) => ({
        proof: `0x${Buffer.from(p.proof).toString("hex")}`,
        nullifier: hex(p.nullifier),
        classIds: p.classIds.map(hex),
      })
      mkdirSync(dirname(out), { recursive: true })
      writeFileSync(
        out,
        JSON.stringify(
          {
            root: hex(tree.root),
            blockNumber: BLOCK,
            threshold: THRESHOLD.toString(),
            token: hex(TOKEN.toField()),
            classIds: current.map(hex),
            olderDirectClassId: hex(OLDER_DIRECT),
            owner: OWNER.toString(),
            current: entry(proofs.current),
            olderDirect: entry(proofs.olderDirect!),
          },
          null,
          2,
        ) + "\n",
      )
    }
  }, 300_000)
})
