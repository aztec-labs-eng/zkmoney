/**
 * SIPA recovery — the escape hatch for deposits the sweep path can never
 * move (sub-fee funding, over-cap). Composes the front-core crypto with an
 * injected L1 submission channel:
 *
 *   1. derive the recovery key (`userStealthPriv + message_secret mod n`) and
 *      fail closed unless its address matches the one the SIPA was deployed
 *      with — a mismatched key would submit a signature the contract rejects,
 *   2. sign the EIP-191 `recoverERC20` digest over a fresh random nonce
 *      (single-use on-chain via the SIPA's `usedNonces`),
 *   3. submit through the caller's channel (any EOA can submit; the
 *      connected wallet pays gas and `target` receives the funds),
 *   4. flip the record to `recovered` once the transaction confirms.
 *
 * Pure over injected collaborators so the sequence is testable without a
 * wallet or RPC.
 */

import { Fr } from "@aztec/aztec.js/fields"
import { EthAddress } from "@aztec/foundation/eth-address"
import type { Address, Hex } from "viem"
import { encodeRecoverErc20Call } from "@obsidion/sdk"
import { logger } from "src/utils/logger"

import {
  buildRecoverErc20Digest,
  signSipaRecovery,
} from "../core/services/deposits/sipa/recoverySignature"
import {
  deriveRecoveryAddress,
  deriveRecoveryPrivateKey,
  type SipaK1Point,
} from "../core/services/deposits/sipa/stealth"
import type {
  SIPADepositRecord,
  SIPADepositStore,
} from "../core/services/deposits/SIPADepositStore"

export interface SipaRecoveryDeps {
  record: Pick<
    SIPADepositRecord,
    "sipaAddress" | "messageSecret" | "recoveryAddress" | "tokenAddress"
  >
  /** The user's stealth keypair (`deriveStealthKey(masterSecret)`). */
  stealthKey: { scalar: bigint; publicKey: SipaK1Point }
  /** Where the recovered funds go — the connected wallet's address. */
  target: Address
  /** Fallback token when the record predates `tokenAddress` tracking. */
  token: Address
  chainId: number
  /** L1 submission channel (connected wallet); resolves to the tx hash. */
  sendTransaction: (to: Address, data: Hex) => Promise<Hex>
  /** Confirmation wait; throws or returns false on a reverted tx. */
  waitForReceipt: (hash: Hex) => Promise<boolean>
  store: Pick<SIPADepositStore, "upsert">
  /** Injectable for tests; defaults to crypto.getRandomValues. */
  makeNonce?: () => Uint8Array
}

export async function runSipaRecovery(deps: SipaRecoveryDeps): Promise<Hex> {
  const { record } = deps
  const messageSecret = Fr.fromHexString(record.messageSecret)

  // Fail closed on a key mismatch: signing with the wrong key wastes the
  // user's gas on a guaranteed SIPA__InvalidSignature revert.
  const derivedAddress = deriveRecoveryAddress(deps.stealthKey.publicKey, messageSecret)
  if (derivedAddress.toString() !== record.recoveryAddress.toLowerCase()) {
    throw new Error(
      "derived recovery address does not match the SIPA's — wrong stealth key for this deposit",
    )
  }
  const recoveryKey = deriveRecoveryPrivateKey(deps.stealthKey.scalar, messageSecret)

  const nonceBytes = deps.makeNonce?.() ?? crypto.getRandomValues(new Uint8Array(32))
  const nonce = Buffer.from(nonceBytes)
  const token = record.tokenAddress ?? deps.token

  const digest = buildRecoverErc20Digest({
    sipa: EthAddress.fromString(record.sipaAddress),
    chainId: BigInt(deps.chainId),
    target: EthAddress.fromString(deps.target),
    token: EthAddress.fromString(token),
    nonce,
  })
  const signature = signSipaRecovery(digest, recoveryKey)

  const call = encodeRecoverErc20Call({
    sipa: record.sipaAddress,
    signature,
    target: deps.target,
    token,
    nonce: `0x${nonce.toString("hex")}` as Hex,
  })

  logger.log(
    `[sipaRecovery] recovering ${record.sipaAddress.slice(0, 10)}… → ${deps.target.slice(
      0,
      10,
    )}… (awaiting wallet signature)`,
  )
  const hash = await deps.sendTransaction(call.to, call.data)
  logger.log(`[sipaRecovery] recovery tx ${hash} sent — awaiting receipt`)
  const confirmed = await deps.waitForReceipt(hash)
  if (!confirmed) {
    throw new Error(`recovery transaction ${hash} reverted`)
  }
  await deps.store.upsert(record.sipaAddress, { phase: "recovered", recoveryTxHash: hash })
  logger.log(`[sipaRecovery] recovered ${record.sipaAddress.slice(0, 10)}… in tx ${hash}`)
  return hash
}
