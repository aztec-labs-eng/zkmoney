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
  encodeSenderChangeForCapsule,
  signReceipt,
  buildReceiptPayload,
  buildSenderChangePayload,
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
    "profiles obsidion transfer_private_to_private (2 capsules + 2 events + custom randomness)",
    async () => {
      const noteRandomness = Fr.random()

      const noteHashInner = Fr.random()
      const l1BlockNumber = 1n

      // Receipt capsule (existing)
      const receiptPayload = buildReceiptPayload({
        noteHashInner,
        amount: TRANSFER_AMOUNT,
        recipientUserId,
        senderTpkMHash,
        senderKeyHash,
        l1BlockNumber,
      })
      const receiptSig = await signReceipt(receiptPayload, p256Signer.privateKey)

      const receiptCapsuleData = encodeReceiptForCapsule({
        noteHashInner,
        amount: TRANSFER_AMOUNT,
        recipientUserId,
        senderTpkMHash,
        l1BlockNumber,
        senderPubKey: p256Signer.publicKey,
        ecdsaSig: receiptSig,
      })
      const kReceipt = noteRandomness
      const receiptCapsule = new Capsule(obsidionToken.address, kReceipt, receiptCapsuleData)

      // Sender-change capsule (new)
      const senderChangePayload = buildSenderChangePayload({
        recipientNoteHashInner: noteHashInner,
        transferAmount: TRANSFER_AMOUNT,
        noteRandomness,
        senderTpkMHash,
        senderKeyHash,
        l1BlockNumber,
      })
      const senderChangeSig = await signReceipt(senderChangePayload, p256Signer.privateKey)

      const senderChangeCapsuleData = encodeSenderChangeForCapsule({
        recipientNoteHashInner: noteHashInner,
        transferAmount: TRANSFER_AMOUNT,
        noteRandomness,
        senderTpkMHash,
        l1BlockNumber,
        senderPubKey: p256Signer.publicKey,
        ecdsaSig: senderChangeSig,
      })
      const kSender = noteRandomness.add(new Fr(1n))
      const senderChangeCapsule = new Capsule(
        obsidionToken.address,
        kSender,
        senderChangeCapsuleData,
      )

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
        capsules: [receiptCapsule, senderChangeCapsule],
      })
    },
    TIMEOUT,
  )
})

/*

=== Benchmark results (2026-02-24) ===

## Wonderland token transfer_private_to_private

================================================================================
EXECUTION PROFILE:  [ 'transfer_private_to_private' ]
================================================================================
┌─────┬──────────────────────────────────────┬─────────────┐
│ ID  │ Method                               │ Gate Count  │
├─────┼──────────────────────────────────────┼─────────────┤
│   1 │ SchnorrAccount:entrypoint            │       54441 │
│   2 │ private_kernel_init                  │       53128 │
│   3 │ SponsoredFPC:sponsor_unconditionally │        5609 │
│   4 │ private_kernel_inner                 │      107186 │
│   5 │ Token:transfer_private_to_private    │       72778 │
│   6 │ private_kernel_inner                 │      107186 │
│   7 │ private_kernel_reset                 │      116309 │
│   8 │ private_kernel_tail                  │       47219 │
│   9 │ hiding_kernel                        │       39338 │
├─────┼──────────────────────────────────────┼─────────────┤
│     │ TOTAL                                │      603194 │
└─────┴──────────────────────────────────────┴─────────────┘
================================================================================


## Obsidion token transfer_private_to_private

================================================================================
EXECUTION PROFILE:  [ 'transfer_private_to_private' ]
================================================================================
┌─────┬──────────────────────────────────────┬─────────────┐
│ ID  │ Method                               │ Gate Count  │
├─────┼──────────────────────────────────────┼─────────────┤
│   1 │ SchnorrAccount:entrypoint            │       54441 │
│   2 │ private_kernel_init                  │       53128 │
│   3 │ SponsoredFPC:sponsor_unconditionally │        5609 │
│   4 │ private_kernel_inner                 │      107186 │
│   5 │ ObsidionToken:transfer_private_to_private │       91774 │
│   6 │ private_kernel_inner                 │      107186 │
│   7 │ private_kernel_reset                 │      125079 │
│   8 │ private_kernel_tail                  │       47219 │
│   9 │ hiding_kernel                        │       39338 │
├─────┼──────────────────────────────────────┼─────────────┤
│     │ TOTAL                                │      630960 │
└─────┴──────────────────────────────────────┴─────────────┘
================================================================================

*/
