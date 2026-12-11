import { mkdirSync, readFileSync, writeFileSync } from "fs"
import { dirname, resolve } from "path"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { Barretenberg, UltraHonkBackend, UltraHonkVerifierBackend } from "@aztec-foundation/bb.js"
import { DomainSeparator } from "@aztec-labs/constants"
import { poseidon2HashWithSeparator } from "@aztec-labs/foundation/crypto/poseidon"
import { Noir, type CompiledCircuit } from "@aztec-foundation/noir-noir_js"
import type { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { getContractInstanceFromInstantiationParams } from "@aztec-labs/stdlib/contract"
import { computeUniqueNoteHash, siloNoteHash } from "@aztec-labs/stdlib/hash"
import { GOLDEN_TICKET_VK_BASE64 } from "@obsidion/core/constants"
import {
  type ContractName,
  DEFAULT_CONTRACTS,
  derivePaylinkKeys,
  type PaylinkParams,
  PaylinkService,
} from "../../src/index.js"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import {
  assertGoldenTicketLinkUnspent,
  assertGoldenTicketNoteSettled,
  buildGoldenTicketWitness,
  GoldenTicketWitnessError,
  goldenTicketNullifier,
  goldenTicketPublicInputVector,
  PAYLINK_NOTE_STORAGE_SLOT,
  prepareGoldenTicketWitness,
} from "../../src/services/paylink/goldenTicket.js"
import {
  decodePaylinkInline,
  encodePaylinkInline,
} from "../../src/services/paylink/link/paylinkInlineCodec.js"
import { getChainTimestamp, waitForPaylinkDepositMined } from "../utils/index.js"
import { setupOxideTokenSandbox } from "../utils/oxide/oxideTokenSandbox.js"
import { sandboxTokenImmutables } from "../utils/oxide/sandboxTokenImmutables.js"
import { TIMEOUT } from "../utils/constants.js"

const CIRCUIT_PATH = resolve(
  __dirname,
  "../../../contracts/src/artifacts/target/golden_ticket/golden_ticket.json",
)
// The account-service fixture's bootstrap subject (private key 0x42…42); the ticket binds to it.
const OWNER = EthAddress.fromString("0x17c5185167401eD00cF5F5b2fc97D9BBfDb7D025")
const AMOUNT = 10n ** 18n
const HOLDER_DIR = `pxe-ticket-${Date.now()}`

type AbiField = string | { inner: string }
const field = (v: AbiField) => Fr.fromString(typeof v === "string" ? v : v.inner)

/** The circuit's hash chain from the ABI inputs alone: note hash, siloed, then unique. */
async function uniqueNoteHashFromInputs(
  inputs: Record<string, unknown>,
  escrow: AztecAddress,
): Promise<Fr> {
  const note = inputs.note as Record<string, AbiField>
  const packed = [
    "hash",
    "sender_hash",
    "data",
    "refundable_until",
    "oidc_key_registry",
    "vkey_hash",
    "token_address",
  ].map((k) => field(note[k]!))
  const noteHash = await poseidon2HashWithSeparator(
    [
      new Fr(PAYLINK_NOTE_STORAGE_SLOT),
      ...packed,
      escrow.toField(),
      field(inputs.randomness as string),
    ],
    DomainSeparator.NOTE_HASH,
  )
  return computeUniqueNoteHash(
    field(inputs.note_nonce as string),
    await siloNoteHash(escrow, noteHash),
  )
}

/**
 * A link holder with no account proves, from a fresh PXE, that the link's note sits under the latest
 * root with at least the threshold, and bb.js verifies it against the circuit's public inputs.
 */
describe("golden ticket: prove a paylink note ≥ threshold under a recent root (e2e)", () => {
  let sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
  let paylinkService: PaylinkService
  let circuit: CompiledCircuit
  let params: PaylinkParams
  let holder: ObsidionWalletTest
  let blockBeforeDeposit: number

  const build = (wallet: ObsidionWalletTest, opts: { threshold: bigint; blockNumber?: number }) =>
    buildGoldenTicketWitness({ wallet, contractService: sandbox.contractService }, params, {
      owner: OWNER,
      ...opts,
    })

  const openHolder = () =>
    ObsidionWalletTest.create(sandbox.node, { dataDirectory: HOLDER_DIR }, undefined, {
      contractService: () => sandbox.contractService,
      tokenImmutables: sandboxTokenImmutables,
    })

  const escrowAddress = async () => {
    const artifact = await sandbox.contractService.getArtifactForContract(
      params.paylinkType as ContractName,
    )
    const keys = await derivePaylinkKeys({
      secretKey: params.secret,
      fallbackKeyHash: params.fallbackKeyHash,
    })
    const instance = await getContractInstanceFromInstantiationParams(artifact, {
      salt: new Fr(0n),
      publicKeys: keys.publicKeys,
    })
    return instance.address
  }

  /** A funded direct link from the sender; `refundable` opens a day-long refund window. */
  const createLink = async (refundable: boolean) => {
    const until = BigInt((await getChainTimestamp(sandbox.node)) + 86400)
    const created = await paylinkService.createPaylinkContract(
      {
        amount: AMOUNT,
        hash: await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect),
        token: sandbox.tokenContract.address,
        window: {
          fromClaimable: 0n,
          untilClaimable: until,
          refundableUntil: refundable ? until : 0n,
        },
        paylinkKeys: await derivePaylinkKeys({
          secretKey: Fr.random(),
          fallbackSecret: Fr.random(),
        }),
      },
      DEFAULT_CONTRACTS.paylinkDirect,
      {
        resolveSpendMetadata: sandbox.resolveSpendMetadata,
        resolveDepositSpendMetadata: sandbox.resolveDepositSpendMetadata,
      },
    )
    await waitForPaylinkDepositMined(sandbox.node, created)
    return decodePaylinkInline(encodePaylinkInline(created))
  }

  beforeAll(async () => {
    circuit = JSON.parse(readFileSync(CIRCUIT_PATH, "utf-8")) as CompiledCircuit
    sandbox = await setupOxideTokenSandbox({
      relayerAccountIndex: 0,
      holderAccountIndex: 0,
      initialFundHuman: "1000",
    })
    const sender = sandbox.accounts[0]!
    await sandbox.wallet.setAccounts([sender])
    paylinkService = new PaylinkService(
      sandbox.wallet,
      sender,
      sandbox.tokenService,
      sandbox.contractService,
      sandbox.teeSigner,
    )

    blockBeforeDeposit = Number(await sandbox.node.getBlockNumber())
    params = await createLink(false)
    holder = await openHolder()
  }, TIMEOUT * 2)

  afterAll(async () => {
    await holder?.stop()
  })

  it(
    "proves and verifies; the public inputs are the vector the server rebuilds",
    async () => {
      const ticket = await build(holder, { threshold: AMOUNT / 2n })
      expect(ticket.publicInputs.token.equals(sandbox.tokenContract.address)).toBe(true)

      // The leaf the builder proves is the one the circuit recomputes from the note preimage.
      const escrow = await escrowAddress()
      const unique = await uniqueNoteHashFromInputs(ticket.inputs, escrow)
      expect(ticket.uniqueNoteHash.equals(unique)).toBe(true)
      expect(ticket.nullifier.equals(await goldenTicketNullifier(unique))).toBe(true)
      const membership = await sandbox.node.getNoteHashMembershipWitness(
        ticket.publicInputs.blockNumber as never,
        unique,
      )
      expect(membership).toBeTruthy()
      expect((ticket.inputs.witness as { leaf_index: string }).leaf_index).toBe(
        `0x${membership!.leafIndex.toString(16)}`,
      )

      const { witness } = await new Noir(circuit).execute(ticket.inputs as never)
      const api = await Barretenberg.new({})
      try {
        const backend = new UltraHonkBackend(circuit.bytecode, api)
        const proof = await backend.generateProof(witness)
        expect(proof.publicInputs).toEqual(
          goldenTicketPublicInputVector(ticket.publicInputs, ticket.nullifier).map((f) =>
            f.toString(),
          ),
        )
        expect(await backend.verifyProof(proof)).toBe(true)
        // Opt-in dump for the account-service verifier test: GOLDEN_TICKET_FIXTURE_OUT=<path>.
        const out = process.env.GOLDEN_TICKET_FIXTURE_OUT
        if (out) {
          mkdirSync(dirname(out), { recursive: true })
          writeFileSync(
            out,
            JSON.stringify(
              {
                proof: Buffer.from(proof.proof).toString("hex"),
                publicInputs: proof.publicInputs,
                root: ticket.publicInputs.root.toString(),
                blockNumber: ticket.publicInputs.blockNumber,
                threshold: ticket.publicInputs.threshold.toString(),
                token: ticket.publicInputs.token.toString(),
                classIds: ticket.publicInputs.classIds.map((c) => c.toString()),
                owner: OWNER.toString(),
                nullifier: ticket.nullifier.toString(),
              },
              null,
              2,
            ),
          )
        }
        // The pinned key is what the account-service verifies with; it must match this circuit.
        const pinned = new UltraHonkVerifierBackend(api)
        expect(
          await pinned.verifyProof({
            ...proof,
            verificationKey: new Uint8Array(Buffer.from(GOLDEN_TICKET_VK_BASE64, "base64")),
          }),
        ).toBe(true)

        // A different owner is a different statement: the same proof must not verify for it.
        const forged = [...proof.publicInputs]
        forged[5] = EthAddress.fromString("0x2222222222222222222222222222222222222222")
          .toField()
          .toString()
        expect(await backend.verifyProof({ proof: proof.proof, publicInputs: forged })).toBe(false)
      } finally {
        await api.destroy()
      }

      // Below the note's amount the witness executes; above it the circuit refuses.
      const tooHigh = await build(holder, { threshold: AMOUNT + 1n })
      await expect(new Noir(circuit).execute(tooHigh.inputs as never)).rejects.toThrow(
        /below threshold/,
      )
    },
    TIMEOUT * 3,
  )

  it(
    "refuses with a retryable error while the note is not under the chosen block",
    async () => {
      const failure = await build(holder, {
        threshold: AMOUNT / 2n,
        blockNumber: blockBeforeDeposit,
      }).then(
        () => undefined,
        (e: unknown) => e,
      )
      expect(failure).toBeInstanceOf(GoldenTicketWitnessError)
      expect((failure as GoldenTicketWitnessError).retryable).toBe(true)
    },
    TIMEOUT,
  )

  it(
    "builds one witness under concurrent PXE work and after a PXE reload",
    async () => {
      const blockNumber = Number(await sandbox.node.getBlockNumber())
      const opts = { threshold: AMOUNT / 2n, blockNumber }
      const [first, concurrent] = await Promise.all([build(holder, opts), build(holder, opts)])

      await holder.stop()
      holder = await openHolder()
      const reloaded = await build(holder, opts)

      const vector = (t: typeof first) =>
        goldenTicketPublicInputVector(t.publicInputs, t.nullifier).map((f) => f.toString())
      for (const other of [concurrent, reloaded]) {
        expect(vector(other)).toEqual(vector(first))
        expect(other.inputs).toEqual(first.inputs)
        expect(other.uniqueNoteHash.equals(first.uniqueNoteHash)).toBe(true)
      }
    },
    TIMEOUT * 2,
  )

  // The escrow never nullifies its note, so the holder's PXE still lists it after a spend.
  it.each(["refund", "claim"] as const)(
    "refuses a link a %s spent after the witness was read, from every guard",
    async (spend) => {
      const link = await createLink(true)
      const deps = { wallet: holder, contractService: sandbox.contractService }
      const prepared = await prepareGoldenTicketWitness(deps, link)
      await assertGoldenTicketNoteSettled(deps, link, prepared)

      const { txPromise } =
        spend === "refund"
          ? await paylinkService.refundPaylink(link)
          : await paylinkService.claimPaylink(DEFAULT_CONTRACTS.paylinkDirect, link, {})
      const spentAt = Number((await txPromise).receipt.blockNumber)
      expect(await paylinkService.paylinkClaimBlock(link)).toBe(spentAt)

      const refusal = (read: Promise<unknown>) =>
        read.then(
          () => undefined,
          (e: unknown) => e,
        )
      for (const failure of [
        await refusal(assertGoldenTicketNoteSettled(deps, link, prepared)),
        await refusal(prepareGoldenTicketWitness(deps, link)),
        await refusal(assertGoldenTicketLinkUnspent(deps, link)),
      ]) {
        expect(failure).toMatchObject({
          code: "registration.ticketLinkSpent",
          detail: `escrow spent in block ${spentAt}`,
        })
      }
    },
    TIMEOUT * 3,
  )
})
