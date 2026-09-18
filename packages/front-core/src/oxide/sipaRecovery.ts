/**
 * SIPA recovery — the escape hatch for deposits the sweep path can never
 * move (sub-fee funding, over-cap). Composes the front-core crypto with an
 * injected L1 submission channel:
 *
 *   1. rebuild the recovery commitment the SIPA's address commits to, from the
 *      record's message secret and the OxideAccount it was derived against,
 *   2. sign the `recoverERC20` digest — wrapped as the account's ERC-7739
 *      PersonalSign, which the SIPA checks through `IERC1271.isValidSignature`
 *      — over a fresh random nonce (single-use on-chain via `usedNonces`),
 *   3. deploy-and-recover atomically when the SIPA has no code yet (relayers
 *      deploy only as part of a sweep, so unswept deposits are counterfactual),
 *      with the CREATE2 args predict-checked against the record's address,
 *   4. submit through the caller's channel (any EOA can submit; the
 *      connected wallet pays gas and `target` receives the funds),
 *   5. stamp the submitted hash, then flip the record to `recovered` once it confirms.
 *
 * Pure over injected collaborators so the sequence is testable without a
 * wallet or RPC.
 */

import { EthAddress } from "@aztec/foundation/eth-address"
import type { Address, Hex } from "viem"
import { accountPersonalSignHash } from "@oxide/l1-contracts"
import {
  buildDepositIntent,
  buildSipaRecoverCall,
  deriveRecoveryCommitment,
  type SipaDeployArgs,
} from "@obsidion/sdk"
import { logger } from "src/utils/logger"

import { buildRecoverErc20Digest } from "../core/services/deposits/sipa/recoverySignature"
import type {
  SIPADepositRecord,
  SIPADepositStore,
} from "../core/services/deposits/SIPADepositStore"

export interface SipaRecoveryDeps {
  record: Pick<
    SIPADepositRecord,
    "sipaAddress" | "phase" | "messageSecret" | "recoveryAccount" | "tokenAddress"
  > &
    Partial<Pick<SIPADepositRecord, "tokenSymbol" | "tokenDecimals">>
  /**
   * Signs as the record's OxideAccount. The account validates an ERC-7739 PersonalSign through
   * `isValidSignature`, and its bootstrap key signs while the account holds no r1 key.
   */
  bootstrap: { sign: (args: { hash: Hex }) => Promise<Hex> }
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
  store: Pick<SIPADepositStore, "get" | "upsert">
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
 * manifest tuple, plus historic ones for a deposit that predates a roll) × both `resweepable`
 * variants — the flag is not persisted, and prediction picks the right combination. Empty when the
 * record lacks its identity fields (pre-discovery).
 */
export function sipaDeployArgCandidates(
  record: Pick<SIPADepositRecord, "recipientHash" | "messageSecret" | "recoveryAccount">,
  deployments: {
    sipaFactory: Address
    pool: Address
    rollupVersion: bigint
    /** The factory's `depositSIPAImplementation()` — constant per factory. */
    implementation: Address
  }[],
): SipaRecoverCandidate[] {
  if (!record.recipientHash || !record.messageSecret || !record.recoveryAccount) return []
  const recoveryCommitment = deriveRecoveryCommitment(
    record.messageSecret as Hex,
    record.recoveryAccount as Address,
  )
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
        recoveryCommitment,
        rollupVersion: d.rollupVersion,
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
  const account = record.recoveryAccount as Address | undefined
  // A record written before recovery moved to the account has no account to authorize through, and
  // its SIPA commits to a recovery address the current contract no longer reads.
  if (!account) {
    throw new Error(
      "this deposit predates account-authorized recovery and cannot be recovered here — contact support",
    )
  }
  // `isValidSignature` cannot answer from an address with no code, so the account must exist first.
  if (!(await deps.deployment.readDeployed(account))) {
    throw new Error(
      `the L1 account ${account} that authorizes this recovery is not deployed yet — deploy it, then retry`,
    )
  }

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
  // The account validates the ERC-7739 PersonalSign wrapper, not the bare digest.
  const signature = await deps.bootstrap.sign({
    hash: accountPersonalSignHash(account, deps.chainId, `0x${digest.toString("hex")}`),
  })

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
      sharedSecretSalt: record.messageSecret as Hex,
      account,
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
  // Stamped before the receipt wait: a session that ends mid-wait must still find the hash. The
  // live phase is kept — a sweep may have been claimed while the wallet signature was pending.
  await deps.store.upsert(record.sipaAddress, {
    phase: deps.store.get(record.sipaAddress)?.phase ?? record.phase,
    recoveryTxHash: hash,
  })
  logger.log(`[sipaRecovery] recovery tx ${hash} sent — awaiting receipt`)
  const confirmed = await deps.waitForReceipt(hash)
  if (!confirmed) {
    throw new Error(`recovery transaction ${hash} reverted`)
  }
  // The record names the token the recovery moved; what it displayed may have been another token
  // that reached the address.
  await deps.store.upsert(record.sipaAddress, {
    phase: "recovered",
    recoveryTxHash: hash,
    tokenAddress: token,
    ...(record.tokenSymbol !== undefined ? { tokenSymbol: record.tokenSymbol } : {}),
    ...(record.tokenDecimals !== undefined ? { tokenDecimals: record.tokenDecimals } : {}),
  })
  logger.log(`[sipaRecovery] recovered ${record.sipaAddress.slice(0, 10)}… in tx ${hash}`)
  return hash
}
