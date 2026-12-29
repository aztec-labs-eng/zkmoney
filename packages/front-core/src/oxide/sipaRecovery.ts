import { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  BaseError,
  ContractFunctionRevertedError,
  ExecutionRevertedError,
  zeroAddress,
  type Address,
  type Hex,
} from "viem"
import type { LegacySipaDeployArgs } from "@obsidion/l1-contracts/legacy_sipa.js"
import type { IntentSipaDeployArgs } from "@obsidion/l1-contracts/intent_sipa.js"
import {
  sipaERC20RecoveryDigest,
  sipaETHRecoveryDigest,
} from "@obsidion/l1-contracts/sipa_recovery.js"
import { deriveRecoveryCommitment } from "@obsidion/l1-contracts/sipa_recovery_commitment.js"
import {
  buildDepositIntent,
  buildSipaRecoverCall,
  type SipaDeployArgs,
  deriveRecoveryAddress,
  deriveRecoveryPrivateKey,
  type SipaK1Point,
} from "@obsidion/sdk"
import { WalletError } from "../engine/errors"
import { logger } from "../utils/logger"

import { isNativeEth } from "./sipaFunding"
import {
  buildRecoverErc20Digest,
  signSipaRecovery,
} from "../core/services/deposits/sipa/recoverySignature"
import {
  originDeployArgs,
  type SipaDeposit,
  type SipaDeposits,
} from "../engine/deposits/sipaDeposits"

export interface SipaRecoveryDeps {
  record: Pick<
    SipaDeposit,
    "sipaAddress" | "phase" | "messageSecret" | "recoveryAddress" | "tokenAddress" | "origin"
  > &
    Partial<Pick<SipaDeposit, "tokenSymbol" | "tokenDecimals">>
  /** The user's stealth keypair (`deriveStealthKey(masterSecret)`). */
  stealthKey: { scalar: bigint; publicKey: SipaK1Point }
  /** Where the recovered funds go — the connected wallet's address. */
  target: Address
  signAccount?: (account: Address, digest: Hex) => Promise<Hex>
  accountInitCode?: Hex
  /** The tokens to recover, each with a balance; the record names the first after the recovery. */
  tokens: readonly [Address, ...Address[]]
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
    candidates: (SipaRecoverCandidate | EncodedSipaDeploy)[]
    /** CREATE2 prediction for one candidate, against its own factory. */
    predict: (candidate: SipaRecoverCandidate | EncodedSipaDeploy) => Promise<Address>
  }
  /** L1 submission channel (connected wallet); resolves to the tx hash. */
  sendTransaction: (to: Address, data: Hex) => Promise<Hex>
  /** Confirmation wait; throws or returns false on a reverted tx. */
  waitForReceipt: (hash: Hex) => Promise<boolean>
  store: Pick<SipaDeposits, "apply">
  /** Injectable for tests; defaults to crypto.getRandomValues. */
  makeNonce?: () => Uint8Array
}

/** One possible CREATE2 origin for a record's SIPA: the deploying factory and its args. */
export type SipaRecoverCandidate =
  | { protocol: "legacy-eoa"; sipaFactory: Address; args: LegacySipaDeployArgs }
  | { protocol: "account"; sipaFactory: Address; args: SipaDeployArgs | IntentSipaDeployArgs }

/** A `deploySIPA` call another generation encoded: its factory's ABI is that generation's. */
export type EncodedSipaDeploy = { protocol: "account"; sipaFactory: Address; deployCall: Hex }

/**
 * CREATE2 candidates for `record` over the deployments it may have been derived under (the current
 * manifest tuple, plus historic ones for a deposit that predates a roll) × both `resweepable`
 * variants — the flag is not persisted, and prediction picks the right combination. Empty when the
 * record lacks its identity fields (pre-discovery).
 */
export function sipaDeployArgCandidates(
  record: Pick<SipaDeposit, "recipientHash" | "recoveryAddress" | "origin">,
  deployments: {
    sipaFactory: Address
    rollupVersion: bigint
    /** The factory's `depositSIPAImplementation()` — constant per factory. */
    implementation: Address
  }[],
): SipaRecoverCandidate[] {
  const origin = record.origin
  if (origin) {
    const args = originDeployArgs(origin)
    return [
      "recoveryAddress" in args
        ? { protocol: "legacy-eoa", sipaFactory: origin.sipaFactory, args }
        : { protocol: "account", sipaFactory: origin.sipaFactory, args },
    ]
  }
  if (!record.recipientHash || !record.recoveryAddress) return []
  return deployments.flatMap((d) => {
    const intent = buildDepositIntent({
      implementation: d.implementation,
      recipientCommitment: record.recipientHash as Hex,
    })
    return [true, false].map((resweepable) => ({
      protocol: "legacy-eoa" as const,
      sipaFactory: d.sipaFactory,
      args: {
        implementation: d.implementation,
        intentHash: intent.intentHash,
        recoveryAddress: record.recoveryAddress as Address,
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
): Promise<SipaRecoverCandidate | EncodedSipaDeploy | null> {
  for (const candidate of deployment.candidates) {
    if ((await deployment.predict(candidate)).toLowerCase() === sipa.toLowerCase()) {
      return candidate
    }
  }
  return null
}

type Recovery = Parameters<typeof buildSipaRecoverCall>[0]["recoveries"][number]

export async function runSipaRecovery(deps: SipaRecoveryDeps): Promise<Hex> {
  const { record } = deps
  const messageSecret = Fr.fromHexString(record.messageSecret)
  // `recoverETH` moves the whole ETH balance, so ETH by both its names is one call.
  const [first, ...rest] = deps.tokens.filter(
    (token, i) => !isNativeEth(token) || deps.tokens.findIndex(isNativeEth) === i,
  ) as [Address, ...Address[]]
  const recoveries: [Recovery, ...Recovery[]] = [await signRecovery(deps, messageSecret, first)]
  for (const token of rest) recoveries.push(await signRecovery(deps, messageSecret, token))

  const deployed = await deps.deployment.readDeployed(record.sipaAddress)
  let origin: SipaRecoverCandidate | EncodedSipaDeploy | null = null
  if (!deployed) {
    origin = await matchDeployArgs(deps.deployment, record.sipaAddress)
    if (!origin) throw new WalletError("recovery.deployUnknown")
  }
  const call = buildSipaRecoverCall({
    deployed,
    deployment: origin ?? undefined,
    recoveries,
    accountInitCode: deps.accountInitCode,
  })

  logger.log(
    `[sipaRecovery] recovering ${record.sipaAddress.slice(0, 10)}… → ${deps.target.slice(
      0,
      10,
    )}… (awaiting wallet signature)`,
  )
  const hash = await deps.sendTransaction(call.to, call.data).catch((err: unknown) => {
    throw isRevert(err) ? new WalletError("recovery.rejected", undefined, { cause: err }) : err
  })
  // Stamped before the receipt wait: a session that ends mid-wait must still find the hash. The
  // live phase is kept — a sweep may have been claimed while the wallet signature was pending.
  await deps.store.apply(record.sipaAddress, { type: "recoverySent", txHash: hash })
  logger.log(`[sipaRecovery] recovery tx ${hash} sent — awaiting receipt`)
  const confirmed = await deps.waitForReceipt(hash)
  if (!confirmed) {
    throw new WalletError("tx.failed", `recovery transaction ${hash} reverted`)
  }
  // The record names the token the recovery moved; what it displayed may have been another token
  // that reached the address.
  await deps.store.apply(record.sipaAddress, {
    type: "recoverySent",
    txHash: hash,
    confirmed: true,
    token: {
      tokenAddress: deps.tokens[0],
      tokenSymbol: record.tokenSymbol,
      tokenDecimals: record.tokenDecimals,
    },
  })
  logger.log(`[sipaRecovery] recovered ${record.sipaAddress.slice(0, 10)}… in tx ${hash}`)
  return hash
}

/** The node refused the recovery as it would revert, such as a batch whose sub-call fails. */
const isRevert = (err: unknown) =>
  err instanceof BaseError &&
  !!err.walk(
    (e) => e instanceof ExecutionRevertedError || e instanceof ContractFunctionRevertedError,
  )

async function signRecovery(
  deps: SipaRecoveryDeps,
  messageSecret: Fr,
  token: Address,
): Promise<Recovery> {
  const { record } = deps
  const nonceBytes = deps.makeNonce?.() ?? crypto.getRandomValues(new Uint8Array(32))
  if (nonceBytes.length !== 32)
    throw new WalletError("invariant", "Recovery nonce must be 32 bytes")
  const nonce = `0x${Buffer.from(nonceBytes).toString("hex")}` as Hex
  // The contract names ETH by the zero address; a route's marker is no ERC-20 to recover.
  const common = {
    sipa: record.sipaAddress,
    target: deps.target,
    token: isNativeEth(token) ? zeroAddress : token,
    nonce,
  }
  const origin = record.origin
  if (origin && origin.protocol !== "legacy-eoa") {
    const account = origin.recoveryAccount
    const commitment = deriveRecoveryCommitment(messageSecret, EthAddress.fromString(account))
    if (commitment.toString().toLowerCase() !== origin.recoveryCommitment.toLowerCase()) {
      throw new WalletError(
        "recovery.keysMismatch",
        "Recovery account does not match the SIPA commitment",
      )
    }
    if (!deps.signAccount)
      throw new WalletError("invariant", "Account recovery signer is unavailable")
    const chainId = BigInt(deps.chainId)
    const signature = await deps.signAccount(
      account,
      isNativeEth(token)
        ? sipaETHRecoveryDigest(record.sipaAddress, chainId, deps.target, nonce)
        : sipaERC20RecoveryDigest(record.sipaAddress, chainId, deps.target, token, nonce),
    )
    return {
      ...common,
      protocol: "account",
      account,
      sharedSecretSalt: messageSecret.toString() as Hex,
      signature,
    }
  }
  const derivedAddress = deriveRecoveryAddress(deps.stealthKey.publicKey, messageSecret)
  if (derivedAddress.toString() !== record.recoveryAddress.toLowerCase()) {
    throw new WalletError(
      "recovery.keysMismatch",
      "derived recovery address does not match the SIPA's — wrong stealth key for this deposit",
    )
  }
  const recoveryKey = deriveRecoveryPrivateKey(deps.stealthKey.scalar, messageSecret)
  const digest = buildRecoverErc20Digest({
    contract: EthAddress.fromString(record.sipaAddress),
    chainId: BigInt(deps.chainId),
    target: EthAddress.fromString(deps.target),
    token: EthAddress.fromString(token),
    nonce: Buffer.from(nonceBytes),
  })
  return { ...common, protocol: "legacy-eoa", signature: signSipaRecovery(digest, recoveryKey) }
}
