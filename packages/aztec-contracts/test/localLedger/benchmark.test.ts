import { Fr } from "@aztec/aztec.js/fields"
import { type SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"
import { Contract } from "@aztec/aztec.js/contracts"
import { loadContractArtifact, type ContractArtifact } from "@aztec/stdlib/abi"
import { type NoirCompiledContract } from "@aztec/stdlib/noir"
import { type AztecAddress } from "@aztec/stdlib/aztec-address"
import { Capsule } from "@aztec/stdlib/tx"
import { createLogger } from "@aztec/foundation/log"
import { beforeAll, describe, it } from "vitest"
import { deriveKeys } from "@aztec/stdlib/keys"

import { TokenContract } from "../../src/artifacts/index.js"
import { ObsidionTokenContract } from "../../src/artifacts/ObsidionToken.js"
import { type ObsidionWalletTest } from "../../src/obsidion/ObsidionWalletTest.js"
import {
  computeSenderKeyHash,
  computeTpkMHash,
  computeUserId,
  createMockP256Signer,
  encodeReceiptForCapsule,
  signReceipt,
  buildReceiptPayload,
  type P256Signer,
} from "../../src/appAttest/localLedger/receiptCrypto.js"
import { profile } from "../utils/profiler.js"
import { setupTest } from "../utils/helper.js"
import { TIMEOUT } from "../utils/constants.js"

const logger = createLogger("test:benchmark")
const MINT_AMOUNT = 10_000n
const TRANSFER_AMOUNT = 300n

async function loadWonderlandArtifact(): Promise<ContractArtifact> {
  const json = await import("../../src/artifacts/target/wonderland_token/token_contract-Token.json")
  return loadContractArtifact(json as unknown as NoirCompiledContract)
}

async function loadObsidionArtifact(): Promise<ContractArtifact> {
  const json = await import(
    "../../src/artifacts/target/obsidion_token/obsidion_token-ObsidionToken.json"
  )
  return loadContractArtifact(json as unknown as NoirCompiledContract)
}

describe("Gate benchmark: wonderland vs obsidion token transfer", () => {
  let wallet: ObsidionWalletTest
  let senderAddress: AztecAddress
  let recipientAddress: AztecAddress
  let fee: SponsoredFeePaymentMethod

  let wonderlandToken: TokenContract
  let obsidionToken: ObsidionTokenContract
  let obsidionArtifact: ContractArtifact

  let p256Signer: P256Signer
  let senderKeyHash: Fr
  let senderTpkMHash: Fr
  let recipientUserId: Fr

  beforeAll(async () => {
    const setup = await setupTest(false)
    wallet = setup.wallet
    const accounts = setup.accounts
    senderAddress = accounts[0].getAddress()
    recipientAddress = accounts[1].getAddress()
    fee = setup.sponsoredFeePaymentMethod

    // --- Identity keys for obsidion receipt ---
    p256Signer = await createMockP256Signer()
    senderKeyHash = await computeSenderKeyHash(p256Signer.publicKey)

    const senderKeys = await deriveKeys(accounts[0].getSecretKey())
    const tpkM = senderKeys.publicKeys.masterTaggingPublicKey
    senderTpkMHash = await computeTpkMHash(tpkM.x, tpkM.y)

    const recipientKeys = await deriveKeys(accounts[1].getSecretKey())
    const rTpkM = recipientKeys.publicKeys.masterTaggingPublicKey
    const rTpkMHash = await computeTpkMHash(rTpkM.x, rTpkM.y)
    const rP256 = await createMockP256Signer()
    const rKeyHash = await computeSenderKeyHash(rP256.publicKey)
    recipientUserId = await computeUserId(rTpkMHash, rKeyHash)

    const sendOpts = { from: senderAddress, fee: { paymentMethod: fee } }

    // --- Deploy + mint wonderland token ---
    const wArtifact = await loadWonderlandArtifact()
    const wDeploy = Contract.deploy(
      wallet,
      wArtifact,
      ["BenchToken", "BT", 9, senderAddress, senderAddress],
      "constructor_with_minter",
    )
    wonderlandToken = (await wDeploy.send(sendOpts).deployed()) as TokenContract

    await (wonderlandToken.methods as any)
      .mint_to_private(senderAddress, MINT_AMOUNT)
      .send(sendOpts)
      .wait()

    logger.info(`Wonderland token: ${wonderlandToken.address}`)

    // --- Deploy + mint obsidion token ---
    obsidionArtifact = await loadObsidionArtifact()
    const oDeploy = ObsidionTokenContract.deploy(
      wallet,
      obsidionArtifact,
      "ObsidionBench",
      "OBB",
      9,
      senderAddress,
    )
    obsidionToken = await oDeploy.send(sendOpts).deployed()

    await obsidionToken.methods.mint_to_private(senderAddress, MINT_AMOUNT).send(sendOpts).wait()

    logger.info(`Obsidion token: ${obsidionToken.address}`)
  }, TIMEOUT)

  it(
    "profiles wonderland transfer_private_to_private (baseline)",
    async () => {
      const interaction = wonderlandToken.methods.transfer_private_to_private(
        senderAddress,
        recipientAddress,
        TRANSFER_AMOUNT,
        0,
      )

      await profile(interaction, {
        from: senderAddress,
        fee: { paymentMethod: fee },
      })
    },
    TIMEOUT,
  )

  it(
    "profiles obsidion transfer_private_to_private (capsule + event + custom randomness)",
    async () => {
      const noteRandomness = Fr.random()

      const noteHashInner = Fr.random()
      const l1BlockNumber = 1n

      const payload = buildReceiptPayload({
        noteHashInner,
        amount: TRANSFER_AMOUNT,
        recipientUserId,
        senderTpkMHash,
        senderKeyHash,
        l1BlockNumber,
      })
      const sig = await signReceipt(payload, p256Signer.privateKey)

      const capsuleData = encodeReceiptForCapsule({
        noteHashInner,
        amount: TRANSFER_AMOUNT,
        recipientUserId,
        senderTpkMHash,
        l1BlockNumber,
        senderPubKey: p256Signer.publicKey,
        ecdsaSig: sig,
      })
      const capsule = new Capsule(obsidionToken.address, noteRandomness, capsuleData)

      const interaction = obsidionToken.methods.transfer_private_to_private(
        senderAddress,
        recipientAddress,
        TRANSFER_AMOUNT,
        noteRandomness,
        0,
      )

      await profile(interaction, {
        from: senderAddress,
        fee: { paymentMethod: fee },
        capsules: [capsule],
      })
    },
    TIMEOUT,
  )
})

/*

=== Benchmark results (2026-02-23, receipt payload V2 with l1BlockNumber) ===

Wonderland Token (baseline):
  Token:transfer_private_to_private    72,778 gates
  TOTAL                               603,194 gates

ObsidionToken (UNCONSTRAINED_ONCHAIN — capsule + event + custom randomness):
  ObsidionToken:transfer_private_to_private    79,399 gates
  TOTAL                                       609,815 gates

Overhead (unconstrained encryption):
  Contract function: +6,621 gates (+9.1%)
  End-to-end total:  +6,621 gates (+1.1%)

Previous run (V1 payload, pre-l1BlockNumber): contract function was 83,727 gates
(+10,949 / +15.0%). The reduction is due to receipt payload V2 dropping receiptId
from the capsule (it's already embedded in the note preimage).

For reference, with CONSTRAINED_ONCHAIN the contract function was 117,639 gates
(+44,861 / +61.6% overhead). Switching to UNCONSTRAINED_ONCHAIN saved ~34k gates
(~76% of the original overhead eliminated), since AES128 encryption is removed from
the proving circuit via dead-code elimination.

Remaining ~6.6k overhead covers: capsule oracle load, inlined note-with-randomness
logic (caller-provided randomness for note_hash_inner precomputation), and the
unconstrained event plaintext construction + tagging.

*/
