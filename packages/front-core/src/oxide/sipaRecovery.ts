/**
 * SIPA recovery — the escape hatch for deposits the sweep path can never
 * move (sub-fee funding, over-cap). Composes the front-core crypto with an
 * injected L1 submission channel:
 *
 *   1. derive the recovery key (`userStealthPriv + message_secret mod n`) and
 *      fail closed unless its address matches the one the SIPA was derived
 *      with — a mismatched key would submit a signature the contract rejects,
 *   2. sign the EIP-191 `recoverERC20` digest over a fresh random nonce
 *      (single-use on-chain via the SIPA's `usedNonces`),
 *   3. deploy-and-recover atomically when the SIPA has no code yet (relayers
 *      deploy only as part of a sweep, so unswept deposits are counterfactual),
 *      with the CREATE2 args predict-checked against the record's address,
 *   4. submit through the caller's channel (any EOA can submit; the
 *      connected wallet pays gas and `target` receives the funds),
 *   5. flip the record to `recovered` once the transaction confirms.
 *
 * Pure over injected collaborators so the sequence is testable without a
 * wallet or RPC.
 */

import { Fr } from "@aztec/aztec.js/fields"
import { EthAddress } from "@aztec/foundation/eth-address"
import type { Address, Hex } from "viem"
import { buildDepositIntent, buildSipaRecoverCall, type SipaDeployArgs } from "@obsidion/sdk"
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
  /**
   * Deploy capability for a SIPA no relayer ever touched. A relayer deploys only as part of a
   * sweep, so the `recoverable` population is typically counterfactual — and `recoverERC20` sent
   * to a codeless address confirms while moving nothing. An undeployed SIPA is deployed and
   * recovered atomically; the CREATE2 args are picked by prediction, so a wrong candidate can
   * never deploy to a stranger's address.
   */
  deployment: {
    /** Whether the SIPA already has code (`getCode` non-empty). */
    readDeployed: (sipa: Address) => Promise<boolean>
    /** Candidate CREATE2 origins (e.g. per manifest generation × resweepable flag). */
    candidates: SipaRecoverCandidate[]
    /** CREATE2 prediction for one candidate, against its own factory. */
    predict: (candidate: SipaRecoverCandidate) => Promise<Address>
  }
  /** L1 submission channel (connected wallet); resolves to the tx hash. */
  sendTransaction: (to: Address, data: Hex) => Promise<Hex>
  /** Confirmation wait; throws or returns false on a reverted tx. */
  waitForReceipt: (hash: Hex) => Promise<boolean>
  store: Pick<SIPADepositStore, "upsert">
  /** Injectable for tests; defaults to crypto.getRandomValues. */
  makeNonce?: () => Uint8Array
}

/** One possible CREATE2 origin for a record's SIPA: the deploying factory and its args. */
export interface SipaRecoverCandidate {
  sipaFactory: Address
  args: SipaDeployArgs
}

/**
 * CREATE2 candidates for `record` over the deployments it may have been derived under (the current
 * manifest tuple, plus historic ones for a deposit that predates a roll). A deposit commits to its
 * recipient, so its intent hash re-derives here, × both `resweepable` variants — the flag is not
 * persisted, and prediction picks the right combination. A registration commits to a word only the
 * record carries (`intentHash`), on the registration implementation, non-resweepable. Empty when
 * the record lacks its identity fields (pre-discovery).
 */
export function sipaDeployArgCandidates(
  record: Pick<SIPADepositRecord, "recipientHash" | "recoveryAddress" | "intent" | "intentHash">,
  deployments: {
    sipaFactory: Address
    pool: Address
    rollupVersion: bigint
    /** The pool's blessed deposit implementation. */
    implementation: Address
    /** The pool's blessed registration implementation; absent where none is readable. */
    registrationImplementation?: Address
  }[],
): SipaRecoverCandidate[] {
  if (!record.recipientHash || !record.recoveryAddress) return []
  if (record.intent === "registration") {
    if (!record.intentHash) return []
    return deployments.flatMap((d) =>
      d.registrationImplementation
        ? [
            {
              sipaFactory: d.sipaFactory,
              args: {
                implementation: d.registrationImplementation,
                intentHash: record.intentHash as Hex,
                recoveryAddress: record.recoveryAddress as Address,
                rollupVersion: d.rollupVersion,
                depositPool: d.pool,
                resweepable: false,
              },
            },
          ]
        : [],
    )
  }
  return deployments.flatMap((d) => {
    const intent = buildDepositIntent({
      implementation: d.implementation,
      recipientCommitment: record.recipientHash as Hex,
    })
    return [true, false].map((resweepable) => ({
      sipaFactory: d.sipaFactory,
      args: {
        implementation: d.implementation,
        intentHash: intent.intentHash,
        recoveryAddress: record.recoveryAddress as Address,
        rollupVersion: d.rollupVersion,
        depositPool: d.pool,
        resweepable,
      },
    }))
  })
}

/** The candidate that CREATE2-predicts `sipa`, or null when none does. */
async function matchDeployArgs(
  deployment: SipaRecoveryDeps["deployment"],
  sipa: Address,
): Promise<SipaRecoverCandidate | null> {
  for (const candidate of deployment.candidates) {
    if ((await deployment.predict(candidate)).toLowerCase() === sipa.toLowerCase()) {
      return candidate
    }
  }
  return null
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
    contract: EthAddress.fromString(record.sipaAddress),
    chainId: BigInt(deps.chainId),
    target: EthAddress.fromString(deps.target),
    token: EthAddress.fromString(token),
    nonce,
  })
  const signature = signSipaRecovery(digest, recoveryKey)

  const deployed = await deps.deployment.readDeployed(record.sipaAddress)
  let origin: SipaRecoverCandidate | null = null
  if (!deployed) {
    origin = await matchDeployArgs(deps.deployment, record.sipaAddress)
    if (!origin) {
      throw new Error(
        "This deposit's address has not been deployed yet, and its deployment details could not " +
          "be reconstructed. The funds are safe at the deposit address — contact support.",
      )
    }
  }
  const call = buildSipaRecoverCall({
    deployed,
    // The predict match above guarantees the origin reproduces the record's address.
    sipaFactory: origin?.sipaFactory,
    deployArgs: origin?.args,
    recover: {
      sipa: record.sipaAddress,
      signature,
      target: deps.target,
      token,
      nonce: `0x${nonce.toString("hex")}` as Hex,
    },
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
