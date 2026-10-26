import { Fr } from "@aztec/aztec.js/fields"
import { isL1ToL2MessageReady } from "@aztec/aztec.js/messaging"
import type { AztecNode } from "@aztec/aztec.js/node"
import { FeeJuiceContract } from "@aztec/noir-contracts.js/FeeJuice"
import { Buffer32 } from "@aztec/foundation/buffer"
import { keccak256 } from "@aztec/foundation/crypto/keccak"
import type { ExtendedViemWalletClient } from "@aztec/ethereum/types"
import { EthAddress } from "@aztec/foundation/eth-address"
import { MockNitroValidatorAbi, type OxidePortalContract } from "@oxide/l1-contracts"
import { fetchUnverifiedAttestation } from "@oxide/oxide-client/enclave_transport.js"
import { getContract, type Address } from "viem"

/**
 * Registers a live mock enclave's attestation on-chain against a MockNitroValidator-backed portal.
 * MockNitroValidator ignores attestation content and returns pointers pre-configured via
 * setRegistrationPtrs, so the attestation is a flat PCR0(48) || userData(32) byte concatenation —
 * no signing, CBOR, or cert chain.
 *
 * Not idempotent across a mid-registration crash: if registerTee lands on L1 but the script dies
 * before consume_signer_registration on L2, re-running against the SAME live enclave reverts
 * AlreadyRegistered. Restart the mock enclave (fresh keys) before retrying.
 */

function ethAddressFromSecpPublicKey(x: Buffer32, y: Buffer32): EthAddress {
  const hash = keccak256(Buffer.concat([x.toBuffer(), y.toBuffer()]))
  return new EthAddress(hash.subarray(12))
}

/** Splits a 32-byte secp256k1 coordinate into the (hi, lo) Fr-field pair the L2 contract's
 *  `consume_signer_registration` and `approved_signers` key expect. */
function coordHalves(value: Buffer32): { hi: Fr; lo: Fr } {
  const buf = value.toBuffer()
  return {
    hi: Fr.fromBuffer(Buffer.concat([Buffer.alloc(16), buf.subarray(0, 16)])),
    lo: Fr.fromBuffer(Buffer.concat([Buffer.alloc(16), buf.subarray(16, 32)])),
  }
}

/**
 * Waits for an L1->L2 message to become consumable, driving the local sequencer forward with a
 * cheap FeeJuice `check_balance` no-op call once per readiness check. Driving and checking must
 * interleave in the same loop: a fixed-count drive phase followed by a separate passive wait can
 * stop short of however many blocks the message actually needs to ripen.
 */
async function waitForMessageConsumable(
  wallet: unknown,
  node: AztecNode,
  sender: unknown,
  paymentMethod: unknown,
  messageHash: Fr,
  timeoutSeconds: number,
): Promise<void> {
  const feeJuiceAddr = (await node.getNodeInfo()).protocolContractAddresses.feeJuice
  const feeJuiceContract = FeeJuiceContract.at(feeJuiceAddr, wallet as never)

  const deadline = Date.now() + timeoutSeconds * 1000
  while (Date.now() < deadline) {
    if (await isL1ToL2MessageReady(node, messageHash)) return
    await feeJuiceContract.methods
      .check_balance(0n)
      .send({ from: sender, fee: { paymentMethod } } as never)
  }
  throw new Error(
    `Timed out after ${timeoutSeconds}s waiting for L1->L2 message ${messageHash.toString()} to become consumable`,
  )
}

export interface L2TokenHandle {
  methods: {
    consume_signer_registration(
      pubKeyXHi: Fr,
      pubKeyXLo: Fr,
      pubKeyYHi: Fr,
      pubKeyYLo: Fr,
      messageLeafIndex: Fr,
    ): {
      send(opts: { from: never; fee: { paymentMethod: never } }): Promise<{ receipt: unknown }>
    }
  }
}

export interface RegisterLiveEnclaveParams {
  enclaveUrl: string
  portal: OxidePortalContract
  nitroValidator: Address
  l1Client: ExtendedViemWalletClient
  node: AztecNode
  /** PXE-backed wallet used to drive filler txs and attach to the L2 token contract. */
  wallet: unknown
  paymentMethod: unknown
  l2Token: L2TokenHandle
  l2Sender: unknown
}

export async function registerLiveEnclave(params: RegisterLiveEnclaveParams): Promise<void> {
  const { attestation, userData } = await fetchUnverifiedAttestation(params.enclaveUrl)
  const ethAddress = ethAddressFromSecpPublicKey(userData.publicKeyX, userData.publicKeyY)

  const existingBinding = await params.portal.getTeeBinding(ethAddress)
  if (!existingBinding.pcr0Hash.isZero()) {
    throw new Error(
      `Enclave ${ethAddress.toString()} is already bound on L1 — this script does not resume a partial ` +
        "registration. Restart the mock enclave (fresh boot keys) and retry registration.",
    )
  }

  const pcr0 = attestation.subarray(0, 48)
  const pcr0Hash = Buffer32.fromBuffer(keccak256(pcr0))
  if (!(await params.portal.isPcr0Approved(pcr0Hash))) {
    await params.portal.approveTeePcr0(pcr0Hash, { waitForReceipt: true })
  }

  // Read the L1 client's own current block timestamp — not Date.now() — since the sandbox harness
  // can warp Anvil/L1 time ahead of wall-clock time, and validatePcr0's freshness check compares
  // against block.timestamp, not the caller's clock.
  const latestBlock = await params.l1Client.getBlock()
  const nitroValidatorContract = getContract({
    address: params.nitroValidator,
    abi: MockNitroValidatorAbi,
    client: params.l1Client,
  })
  await nitroValidatorContract.write.setRegistrationPtrs([latestBlock.timestamp * 1000n, 0n, 48n])

  const { event } = await params.portal.registerTee(
    attestation,
    Buffer.alloc(0),
    userData.publicKeyX,
    userData.publicKeyY,
    userData.encPubKeyX,
    userData.encPubKeyY,
    { waitForReceipt: true },
  )
  if (!event) throw new Error("registerTee did not return a TEEAdded event")

  const xCoords = coordHalves(userData.publicKeyX)
  const yCoords = coordHalves(userData.publicKeyY)

  await waitForMessageConsumable(
    params.wallet,
    params.node,
    params.l2Sender,
    params.paymentMethod,
    event.messageKey,
    5 * 60,
  )

  await params.l2Token.methods
    .consume_signer_registration(
      xCoords.hi,
      xCoords.lo,
      yCoords.hi,
      yCoords.lo,
      new Fr(event.leafIndex),
    )
    .send({ from: params.l2Sender, fee: { paymentMethod: params.paymentMethod } } as never)
}
