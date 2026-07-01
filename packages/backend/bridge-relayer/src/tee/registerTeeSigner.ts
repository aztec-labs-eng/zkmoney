/**
 * TEE signer-registration choreography.
 *
 * Drives the L1 → L2 round trip that takes a `LocalTEESignerClient` from
 * "key material exists in process" to "approved on L2 and ready to attest
 * notes / exits":
 *
 *   1. `nitroValidator.decodeAttestationTbs(fixture.attestationCose)`
 *      — pure read against the on-chain validator; splits COSE_Sign1 into
 *      the (tbs, signature) pair `registerTee` expects.
 *   2. `portal.setApprovedTeePcr0(hashPcr0(pcr0), true)`
 *      — owner-only; allowlists the fixture's PCR0 so the validator accepts.
 *   3. `portal.registerTee(tbs, signature, pubX, pubY, x25519)`
 *      — permissionless; validates attestation, emits `TEEAdded`, enqueues
 *      an L1→L2 `register_signer` message in the inbox. The portal derives
 *      the eth address from the secp256k1 pubkey on-chain — callers no
 *      longer pass it explicitly.
 *   4. Wait for the L1→L2 message to be consumable (sandbox: advance blocks
 *      by submitting empty txs; testnet: poll readiness).
 *   5. `bridge.consume_signer_registration(xHi, xLo, yHi, yLo, leafIndex)` from
 *      the relayer L2 account — writes `approved_signers[poseidon2(x,y)] = true`
 *      at storage slot 4. The secp256k1 coordinates are split into (hi, lo)
 *      128-bit-bounded field halves via `splitSecpCoord`.
 *
 * Transplanted from
 * `vendor/oxide/yarn-project/end-to-end-oxide/src/test_utils/bridge_factory.ts:200-300`.
 * Differs in two places: (a) we use `waitForMessageConsumable` rather than
 * oxide's rollup-aware `makeInboxMessageConsumable` because obsidion's
 * sandbox infra is RollupSetup-free; (b) the relayer account, not a
 * test-fixture deployer, sends the L2 consume tx.
 */

import { AztecAddress } from "@aztec/aztec.js/addresses"
import { Fr } from "@aztec/aztec.js/fields"
import { createLogger, type Logger } from "@aztec/foundation/log"
import { Gas, GasSettings } from "@aztec/stdlib/gas"
import type { BaseAccount } from "@aztec/aztec.js/account"
import type { FeePaymentMethod } from "@aztec/aztec.js/fee"
import type { Hex } from "viem"
import { getContract } from "viem"
import { isL1ToL2MessageReady } from "@aztec/aztec.js/messaging"

import type { TEEPortalContract } from "@oxide/l1-contracts"
import { NitroValidatorAbi } from "@oxide/l1-contracts"
import { splitSecpCoord } from "@oxide/oxide-lib/types.js"
import type { TestAttestationFixture } from "@oxide/end-to-end/dest/src/test_utils/gen_test_attestation.js"
import { hashPcr0 } from "@oxide/oxide-lib/attestation/pcr0.js"

import {
  AssertedTokenContract,
  sendEmptyTxs,
  getBlockBaseMaxFees,
  Network,
  type NetworkType,
} from "@obsidion/sdk"
import { ObsidionWalletBackend } from "@obsidion/sdk/backend"
import type { ContractArtifact } from "@aztec/stdlib/abi"
import type { ExtendedViemWalletClient } from "@aztec/ethereum/types"

import type { ITEESigner } from "./ITEESigner.js"

export interface RegisterTeeSignerParams {
  /** The signer whose keys get registered. Must already have its bridge context
   *  pointing at the deployed (portal, l2Bridge, rollupVersion) tuple. */
  signer: ITEESigner
  /** Typed portal wrapper returned by `deployBridgeContractsWithRealNitro`. */
  portal: TEEPortalContract
  /** Nitro attestation fixture bound to the signer's keys (also from the deploy step). */
  fixture: TestAttestationFixture
  /** Address of the deployed `NitroValidator`. */
  nitroValidatorAddress: Hex
  /** Deployed L2 bridge address — `consume_signer_registration` runs on this contract. */
  l2BridgeAddress: AztecAddress
  /** L2 bridge artifact for instantiating `AssertedTokenContract.at(...)`. */
  bridgeArtifact: ContractArtifact
  /** Aztec wallet backend that owns the `relayerAccount` PXE / sim infra. */
  wallet: ObsidionWalletBackend
  /** L2 account that submits the `consume_signer_registration` tx. */
  relayerAccount: BaseAccount
  /** Extended viem client used for the L1 reads + writes. */
  l1Client: ExtendedViemWalletClient
  /** Network kind — drives the sandbox-mode block advancement loop. */
  network: NetworkType
  /** Fee method for the L2 consume tx. */
  feePaymentMethod?: FeePaymentMethod
  /** Max seconds to wait for the L1→L2 message to become consumable. Default 300. */
  timeoutSeconds?: number
  /** Optional logger override; defaults to `createLogger("registerTeeSigner")`. */
  logger?: Logger
}

/**
 * Run the full L1+L2 registration sequence for `signer`. Idempotent on the
 * L1 side: re-running against an already-approved PCR0 / already-registered
 * TEE will revert at step 3 with `TeeAlreadyRegistered`. Callers that need
 * resumability should check `portal.read.$bindings(...)` first.
 */
export async function registerTeeSigner(params: RegisterTeeSignerParams): Promise<void> {
  const logger = params.logger ?? createLogger("registerTeeSigner")
  const timeoutSeconds = params.timeoutSeconds ?? 300

  const { signer, portal, fixture, l2BridgeAddress } = params
  const pcr0 = fixture.summary.pcr0

  // Step 1: split COSE_Sign1 into (tbs, signature) via NitroValidator read.
  // `decodeAttestationTbs` is a pure view — no state change.
  logger.info(`Decoding attestation TBS via NitroValidator at ${params.nitroValidatorAddress}`)
  const nitroValidator = getContract({
    address: params.nitroValidatorAddress,
    abi: NitroValidatorAbi,
    client: params.l1Client,
  })
  const [tbsHex, signatureHex] = (await nitroValidator.read.decodeAttestationTbs([
    `0x${fixture.attestationCose.toString("hex")}`,
  ])) as [Hex, Hex]
  const attestationTbs = Buffer.from(tbsHex.slice(2), "hex")
  const signature = Buffer.from(signatureHex.slice(2), "hex")

  // Step 2: PCR0 allowlist entry. `hashPcr0` is keccak256 of the 48-byte PCR0;
  // matches what `TEERegistrationLib._verifyAttestationTbs` recomputes.
  const pcr0Hash = hashPcr0(pcr0)
  logger.info(`Allowlisting PCR0 ${pcr0Hash.toString()} on portal ${portal.address.toString()}`)
  await portal.approveTeePcr0(pcr0Hash, { waitForReceipt: true })

  // Step 3: register on L1. Decoded TEEAdded event carries the inbox key+leaf
  // we need to consume on L2. The portal derives the eth address on-chain
  // from the secp256k1 pubkey — `registerTee` takes 5 args, not 6.
  logger.info(
    `Registering TEE: eth=${signer.ethAddress.toString()}, pubKeyX=${signer.publicKey.x.toString()}`,
  )
  const { event: teeAdded } = await portal.registerTee(
    attestationTbs,
    signature,
    signer.publicKey.x,
    signer.publicKey.y,
    // v5 registers the P-256 encryption key as its two affine coordinates.
    signer.encryptionPublicKey.x,
    signer.encryptionPublicKey.y,
    { waitForReceipt: true },
  )
  if (!teeAdded) {
    throw new Error("registerTeeSigner: TEEAdded event missing from L1 receipt")
  }
  const { messageKey, leafIndex } = teeAdded
  logger.info(`TEEAdded: messageKey=${messageKey.toString()}, leafIndex=${leafIndex}`)

  // Step 4: wait for the L1→L2 register_signer message to be consumable.
  // `messageKey` from the TEEAdded event is what `Inbox.sendL2Message`
  // returned — i.e. the inbox leaf hash (the "message hash" in
  // `isL1ToL2MessageReady` terminology). Pass it directly; do NOT rebuild
  // a new L1ToL2Message from it (it is not a contentHash — that's the
  // inner field of the message, and double-hashing it produces a value
  // the node never sees).
  await waitForL1ToL2MessageConsumable({
    wallet: params.wallet,
    adminAccount: params.relayerAccount,
    messageHash: messageKey,
    network: params.network,
    feePaymentMethod: params.feePaymentMethod,
    timeoutSeconds,
    logger,
  })

  // Step 5: consume on L2 — flips `approved_signers[poseidon2(x,y)]` to true.
  logger.info("Consuming registration message on L2")
  const bridge = AssertedTokenContract.at(
    l2BridgeAddress,
    params.bridgeArtifact,
    params.wallet,
  )

  // Price against the block base fee, not just the min-fee floor, or the sequencer drops the
  // L2 consume tx as underpriced; see getBlockBaseMaxFees.
  const maxFeesPerGas = await getBlockBaseMaxFees(params.wallet.node)
  const { txsLimits } = await params.wallet.node.getNodeInfo()
  const gasSettings = GasSettings.fallback({
    maxFeesPerGas,
    gasLimits: Gas.from(txsLimits.gas),
  })
  const sendOptions = {
    from: params.relayerAccount.getAddress(),
    fee: params.feePaymentMethod
      ? { paymentMethod: params.feePaymentMethod, gasSettings }
      : { gasSettings },
  }

  // Split secp256k1 coords into (hi, lo) 128-bit-bounded field halves.
  // L2 verifier expects the 4-field representation; `splitSecpCoord` is the
  // canonical helper.
  const { hi: pubKeyXHi, lo: pubKeyXLo } = splitSecpCoord(signer.publicKey.x)
  const { hi: pubKeyYHi, lo: pubKeyYLo } = splitSecpCoord(signer.publicKey.y)

  const { receipt } = await bridge.methods
    .consume_signer_registration(
      pubKeyXHi,
      pubKeyXLo,
      pubKeyYHi,
      pubKeyYLo,
      new Fr(leafIndex),
    )
    .send(sendOptions)

  logger.info(`consume_signer_registration landed in tx ${receipt.txHash.toString()}`)
}

/**
 * Wait until the L1→L2 register_signer message can be consumed on L2.
 * Sandbox mode advances blocks via empty txs; production polls readiness.
 *
 * The `messageHash` is the inbox leaf hash returned by
 * `Inbox.sendL2Message` (and re-emitted in the `TEEAdded` event's
 * `messageKey` field). Aztec's `isL1ToL2MessageReady(node, leafHash)`
 * checks the tree membership against that leaf directly.
 */
async function waitForL1ToL2MessageConsumable(args: {
  wallet: ObsidionWalletBackend
  adminAccount: BaseAccount
  messageHash: Fr
  network: NetworkType
  feePaymentMethod?: FeePaymentMethod
  timeoutSeconds: number
  logger: Logger
}): Promise<void> {
  const { wallet, adminAccount, messageHash, network, logger } = args

  logger.info(`Waiting for L1→L2 message ${messageHash.toString()} to be consumable...`)

  const deadline = Date.now() + args.timeoutSeconds * 1000
  while (Date.now() < deadline) {
    if (network === Network.SANDBOX) {
      logger.debug("Sandbox: advancing chain via empty txs")
      await sendEmptyTxs(wallet, adminAccount, 2, args.feePaymentMethod)
    }
    const ready = await isL1ToL2MessageReady(wallet.node, messageHash)
    if (ready) {
      logger.info("L1→L2 message is consumable")
      return
    }
    if (network !== Network.SANDBOX) {
      await new Promise((r) => setTimeout(r, 10000))
    }
  }
  throw new Error(
    `registerTeeSigner: timed out waiting for L1→L2 register_signer message ${messageHash.toString()} after ${args.timeoutSeconds}s`,
  )
}
