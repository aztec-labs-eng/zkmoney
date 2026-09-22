import { mkdirSync, readFileSync, writeFileSync } from "fs"
import { dirname } from "path"
import { resolve } from "path"
import { beforeAll, describe, expect, it } from "vitest"
import { EthAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { Barretenberg, UltraHonkBackend, UltraHonkVerifierBackend } from "@aztec/bb.js"
import { Noir, type CompiledCircuit } from "@aztec/noir-noir_js"
import { GOLDEN_TICKET_VK_BASE64 } from "@obsidion/core/constants"
import { DEFAULT_CONTRACTS, derivePaylinkKeys, PaylinkService } from "../../src"
import { ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest"
import {
  buildGoldenTicketWitness,
  goldenTicketPublicInputVector,
} from "../../src/services/paylink/goldenTicket"
import { getChainTimestamp, waitForPaylinkDepositMined } from "../utils"
import { setupOxideTokenSandbox } from "../utils/oxideTokenSandbox"
import { TIMEOUT } from "../utils/constants"

const CIRCUIT_PATH = resolve(
  __dirname,
  "../../../contracts/src/artifacts/target/golden_ticket/golden_ticket.json",
)
// The account-service fixture's bootstrap subject (private key 0x42…42); the ticket binds to it.
const OWNER = EthAddress.fromString("0x17c5185167401eD00cF5F5b2fc97D9BBfDb7D025")
const AMOUNT = 10n ** 18n

/**
 * A link holder with no account proves, from a fresh PXE, that the link's note sits under the latest
 * root with at least the threshold, and bb.js verifies it against the circuit's public inputs.
 */
describe("golden ticket: prove a paylink note ≥ threshold under a recent root (e2e)", () => {
  let sandbox: Awaited<ReturnType<typeof setupOxideTokenSandbox>>
  let paylinkService: PaylinkService
  let circuit: CompiledCircuit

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
      undefined,
      sandbox.teeSigner,
    )
  }, TIMEOUT * 2)

  it(
    "proves and verifies; the public inputs are the vector the server rebuilds",
    async () => {
      const created = await paylinkService.createPaylinkContract(
        {
          amount: AMOUNT,
          hash: await paylinkService.computeCommitmentHash(DEFAULT_CONTRACTS.paylinkDirect),
          token: sandbox.tokenContract.address,
          window: {
            fromClaimable: 0n,
            untilClaimable: BigInt((await getChainTimestamp(sandbox.node)) + 86400),
            refundableUntil: 0n,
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
      const params = await PaylinkService.parsePaylinkUrl(
        await paylinkService.generatePaymentLink(created),
      )

      const holder = await ObsidionWalletTest.create(sandbox.node, {
        dataDirectory: `pxe-ticket-${Date.now()}`,
      })
      const deps = { wallet: holder, contractService: sandbox.contractService }
      const ticket = await buildGoldenTicketWitness(deps, params, {
        threshold: AMOUNT / 2n,
        owner: OWNER,
      })
      expect(ticket.publicInputs.token.equals(sandbox.tokenContract.address)).toBe(true)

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
      const tooHigh = await buildGoldenTicketWitness(deps, params, {
        threshold: AMOUNT + 1n,
        owner: OWNER,
      })
      await expect(new Noir(circuit).execute(tooHigh.inputs as never)).rejects.toThrow(
        /below threshold/,
      )
    },
    TIMEOUT * 3,
  )
})
