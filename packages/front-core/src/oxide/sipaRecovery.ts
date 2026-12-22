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
  stealthKey: { scalar: bigint; publicKey: SipaK1Point }
  target: Address
  signAccount?: (account: Address, digest: Hex) => Promise<Hex>
  accountInitCode?: Hex
  tokens: readonly [Address, ...Address[]]
  chainId: number
  deployment: {
    readDeployed: (sipa: Address) => Promise<boolean>
    candidates: (SipaRecoverCandidate | EncodedSipaDeploy)[]
    predict: (candidate: SipaRecoverCandidate | EncodedSipaDeploy) => Promise<Address>
  }
  sendTransaction: (to: Address, data: Hex) => Promise<Hex>
  waitForReceipt: (hash: Hex) => Promise<boolean>
  store: Pick<SipaDeposits, "apply">
  makeNonce?: () => Uint8Array
}

export type SipaRecoverCandidate =
  | { protocol: "legacy-eoa"; sipaFactory: Address; args: LegacySipaDeployArgs }
  | { protocol: "account"; sipaFactory: Address; args: SipaDeployArgs | IntentSipaDeployArgs }

export type EncodedSipaDeploy = { protocol: "account"; sipaFactory: Address; deployCall: Hex }

export function sipaDeployArgCandidates(
  record: Pick<SipaDeposit, "recipientHash" | "recoveryAddress" | "origin">,
  deployments: {
    sipaFactory: Address
    rollupVersion: bigint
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
  await deps.store.apply(record.sipaAddress, { type: "recoverySent", txHash: hash })
  logger.log(`[sipaRecovery] recovery tx ${hash} sent — awaiting receipt`)
  const confirmed = await deps.waitForReceipt(hash)
  if (!confirmed) {
    throw new WalletError("tx.failed", `recovery transaction ${hash} reverted`)
  }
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
