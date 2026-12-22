import { createHash } from "crypto"
import { readFileSync } from "node:fs"
import { KMSClient, GetPublicKeyCommand } from "@aws-sdk/client-kms"
import { Fr } from "@aztec-labs/aztec.js/fields"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { FunctionSelector, type ContractArtifact } from "@aztec-labs/stdlib/abi"
import { getContractClassFromArtifact } from "@aztec-labs/stdlib/contract"
import { domainSeparator, toBytes, type Hex, type PublicClient } from "viem"
import { privateKeyToAccount } from "viem/accounts"
import {
  claimFpcGateGas,
  claimFpcOverheadGas,
  deriveClaimFpcGasBudgets,
  type ClaimFpcMeasuredTx,
  KIND_BY_ADDRESS,
  KIND_BY_ANY,
  KIND_BY_CLASS,
  KIND_BY_SELF,
  CLAIM_FPC_GATE_NONE,
  buildClaimFpcPolicy,
  bytes32ToFieldPair,
  gateSelector,
  padClaimFpcRails,
  serializeClaimFpcPolicyManifest,
  type ClaimFpcConfig,
  type ClaimFpcGateKind,
  type ClaimFpcRail,
  type ClaimFpcRailPolicySpec,
  type ClaimFpcWhitelistEntry,
} from "@obsidion/sdk"
import { PORTAL_CONSTANT_SECRET } from "@oxide/oxide-lib/oxide_constants.gen.js"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  CLAIM_FPC_MAX_BATCH_DA_GAS,
  CLAIM_FPC_MAX_BATCH_L2_GAS,
  CLAIM_FPC_MAX_FEE_PER_GAS,
} from "@obsidion/core/constants"

export function claimFpcMaxFeePerGas(raw = process.env.CLAIM_FPC_MAX_FEE_PER_GAS): bigint {
  if (raw === undefined || raw === "") return CLAIM_FPC_MAX_FEE_PER_GAS
  if (!/^[1-9][0-9]*$/.test(raw)) {
    throw new Error(`CLAIM_FPC_MAX_FEE_PER_GAS must be a positive integer, got "${raw}"`)
  }
  const fee = BigInt(raw)
  if (batchFeeCapGas() * fee >= 2n ** 128n) {
    throw new Error(`CLAIM_FPC_MAX_FEE_PER_GAS ${raw} prices a batch's fee cap past a u128`)
  }
  return fee
}

function batchFeeCapGas(): bigint {
  const gas = [
    { daGas: CLAIM_FPC_MAX_BATCH_DA_GAS, l2Gas: CLAIM_FPC_MAX_BATCH_L2_GAS },
    claimFpcOverheadGas(),
    claimFpcGateGas("nameClaim"),
    claimFpcGateGas("registration"),
  ]
  return gas.reduce((sum, { daGas, l2Gas }) => sum + BigInt(daGas) + BigInt(l2Gas), 0n)
}

const MAX_DAILY_TX = 100
const REFILL_PERIOD_SECONDS = 86400n

function batchCapsMaxFee(maxFeePerGas: bigint): bigint {
  return (BigInt(CLAIM_FPC_MAX_BATCH_DA_GAS) + BigInt(CLAIM_FPC_MAX_BATCH_L2_GAS)) * maxFeePerGas
}

export type ClaimFpcPolicyMode = "open" | "per-call"
export const CLAIM_FPC_POLICY_MODE: ClaimFpcPolicyMode = "open"

export const CLAIM_FPC_RAIL_REGISTRATION_BROADCAST = "registration-broadcast"
export const CLAIM_FPC_RAIL_REGISTERED = "registered"
export const CLAIM_FPC_RAIL_VOUCHER = "voucher"

export interface RailSpec {
  name: string
  gate: ClaimFpcGateKind
  policy: ClaimFpcPolicyMode
  maxTx: number
  refillPeriod: bigint
}

export const CLAIM_FPC_RAILS: RailSpec[] = [
  {
    name: CLAIM_FPC_RAIL_REGISTRATION_BROADCAST,
    gate: "nameClaim",
    policy: "open",
    maxTx: 1,
    refillPeriod: 0n,
  },
  {
    name: CLAIM_FPC_RAIL_REGISTERED,
    gate: "registration",
    policy: CLAIM_FPC_POLICY_MODE,
    maxTx: MAX_DAILY_TX,
    refillPeriod: REFILL_PERIOD_SECONDS,
  },
  {
    name: CLAIM_FPC_RAIL_VOUCHER,
    gate: "none",
    policy: "open",
    maxTx: 1,
    refillPeriod: 0n,
  },
]

const FACTORY_IMPLEMENTATION_ABI = [
  {
    name: "implementation",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "address" }],
  },
] as const

function canonicalConfigValue(value: unknown): unknown {
  if (typeof value === "bigint") return `bigint:${value}`
  if (value === null || value === undefined) return null
  if (Array.isArray(value)) return value.map(canonicalConfigValue)
  if (typeof value === "object") {
    const hex = String(value)
    if (hex.startsWith("0x")) return hex
    const record = value as Record<string, unknown>
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, canonicalConfigValue(record[key])]),
    )
  }
  return value
}

export function hashClaimFpcConfig(config: ClaimFpcConfig): string {
  const canonical = JSON.stringify(canonicalConfigValue(config))
  return `0x${createHash("sha256").update(canonical).digest("hex")}`
}

export interface ClaimFpcPerCallPolicyInputs {
  token: AztecAddress
  artifacts: {
    token: ContractArtifact
    paylinkDirect: ContractArtifact
    paylinkEmail: ContractArtifact
    account: ContractArtifact
    broadcaster: ContractArtifact
  }
  sipa: {
    broadcaster: AztecAddress
  }
}

export interface ClaimFpcConfigInputs {
  l1: PublicClient
  registry: Hex
  namePortal: Hex
  factory: Hex
  implementation?: Hex
  chainId: number
  domainOwnerPubKey: Hex
  claimFpcArtifact: ContractArtifact
  surface: ClaimFpcPerCallPolicyInputs
  maxFeePerGas: bigint
  rails?: RailSpec[]
}

function pricedFee(gas: ClaimFpcMeasuredTx, maxFeePerGas: bigint): bigint {
  return (BigInt(gas.daGas) + BigInt(gas.l2Gas)) * maxFeePerGas
}

async function selectorField(artifact: ContractArtifact, name: string): Promise<Fr> {
  const abi = artifact.functions.find((f) => f.name === name)
  if (!abi) throw new Error(`artifact "${artifact.name}" has no function "${name}"`)
  return (await FunctionSelector.fromNameAndParameters(abi.name, abi.parameters)).toField()
}

export async function buildClaimFpcPerCallEntries(
  inputs: ClaimFpcPerCallPolicyInputs,
  maxFeePerGas: bigint,
): Promise<ClaimFpcWhitelistEntry[]> {
  const { token, artifacts, sipa } = inputs
  const accountClassId = (await getContractClassFromArtifact(artifacts.account)).id
  const paylinkClassId = (await getContractClassFromArtifact(artifacts.paylinkDirect)).id
  const paylinkEmailClassId = (await getContractClassFromArtifact(artifacts.paylinkEmail)).id
  const tokenField = token.toField()

  const {
    mAuth,
    mSipaNotify,
    mL1Operation,
    mL1Operation4k,
    mL1OperationPair,
    mPublishDa,
    mTransfer,
    mWithdraw,
    mPaylinkDeposit,
    mPaylinkClaim,
    mPaylinkClaimToL1,
    mPaylinkClaimWithWithdrawal,
    mPaylinkEmailClaimToL1,
    mPaylinkEmailClaim,
  } = deriveClaimFpcGasBudgets(claimFpcOverheadGas())

  return [
    {
      kind: KIND_BY_ADDRESS,
      target: tokenField,
      selector: await selectorField(artifacts.token, "transfer"),
      max_fee: pricedFee(mTransfer, maxFeePerGas),
    },
    {
      kind: KIND_BY_ADDRESS,
      target: tokenField,
      selector: await selectorField(artifacts.token, "withdraw"),
      max_fee: pricedFee(mWithdraw, maxFeePerGas),
    },
    {
      kind: KIND_BY_ADDRESS,
      target: tokenField,
      selector: await selectorField(artifacts.token, "publish_da"),
      max_fee: pricedFee(mPublishDa, maxFeePerGas),
    },
    {
      kind: KIND_BY_CLASS,
      target: paylinkClassId,
      selector: await selectorField(artifacts.paylinkDirect, "deposit"),
      max_fee: pricedFee(mPaylinkDeposit, maxFeePerGas),
    },
    {
      kind: KIND_BY_CLASS,
      target: paylinkClassId,
      selector: await selectorField(artifacts.paylinkDirect, "claim"),
      max_fee: pricedFee(mPaylinkClaim, maxFeePerGas),
    },
    {
      kind: KIND_BY_CLASS,
      target: paylinkClassId,
      selector: await selectorField(artifacts.paylinkDirect, "refund"),
      max_fee: pricedFee(mPaylinkClaim, maxFeePerGas),
    },
    {
      kind: KIND_BY_CLASS,
      target: paylinkClassId,
      selector: await selectorField(artifacts.paylinkDirect, "claim_to_l1"),
      max_fee: pricedFee(mPaylinkClaimToL1, maxFeePerGas),
    },
    {
      kind: KIND_BY_CLASS,
      target: paylinkClassId,
      selector: await selectorField(artifacts.paylinkDirect, "claim_with_withdrawal"),
      max_fee: pricedFee(mPaylinkClaimWithWithdrawal, maxFeePerGas),
    },
    {
      kind: KIND_BY_CLASS,
      target: paylinkEmailClassId,
      selector: await selectorField(artifacts.paylinkEmail, "claim_to_l1"),
      max_fee: pricedFee(mPaylinkEmailClaimToL1, maxFeePerGas),
    },
    {
      kind: KIND_BY_CLASS,
      target: paylinkEmailClassId,
      selector: await selectorField(artifacts.paylinkEmail, "deposit"),
      max_fee: pricedFee(mPaylinkDeposit, maxFeePerGas),
    },
    {
      kind: KIND_BY_CLASS,
      target: paylinkEmailClassId,
      selector: await selectorField(artifacts.paylinkEmail, "claim"),
      max_fee: pricedFee(mPaylinkEmailClaim, maxFeePerGas),
    },
    {
      kind: KIND_BY_CLASS,
      target: paylinkEmailClassId,
      selector: await selectorField(artifacts.paylinkEmail, "refund"),
      max_fee: pricedFee(mPaylinkClaim, maxFeePerGas),
    },
    {
      kind: KIND_BY_CLASS,
      target: accountClassId,
      selector: await selectorField(artifacts.account, "authorize_intents"),
      max_fee: pricedFee(mAuth, maxFeePerGas),
    },
    {
      kind: KIND_BY_ADDRESS,
      target: tokenField,
      selector: await selectorField(artifacts.token, "notify_sipa_recipient"),
      max_fee: pricedFee(mSipaNotify, maxFeePerGas),
    },
    {
      kind: KIND_BY_ADDRESS,
      target: sipa.broadcaster.toField(),
      selector: await selectorField(artifacts.broadcaster, "broadcast_l1_operation_2k"),
      max_fee: pricedFee(mL1Operation, maxFeePerGas),
    },
    {
      kind: KIND_BY_ADDRESS,
      target: sipa.broadcaster.toField(),
      selector: await selectorField(artifacts.broadcaster, "broadcast_l1_operation_4k"),
      max_fee: pricedFee(mL1Operation4k, maxFeePerGas),
    },
    {
      kind: KIND_BY_ADDRESS,
      target: sipa.broadcaster.toField(),
      selector: await selectorField(artifacts.broadcaster, "broadcast_l1_operation_pair_2k"),
      max_fee: pricedFee(mL1OperationPair, maxFeePerGas),
    },
  ]
}

export async function buildClaimFpcRailEntries(
  spec: RailSpec,
  surface: ClaimFpcPerCallPolicyInputs,
  claimFpcArtifact: ContractArtifact,
  maxFeePerGas: bigint,
): Promise<ClaimFpcWhitelistEntry[]> {
  if (spec.policy === "open") {
    return [
      {
        kind: KIND_BY_ANY,
        target: Fr.ZERO,
        selector: Fr.ZERO,
        max_fee: batchCapsMaxFee(maxFeePerGas),
      },
    ]
  }
  const entries = await buildClaimFpcPerCallEntries(surface, maxFeePerGas)
  const { mGift } = deriveClaimFpcGasBudgets(claimFpcOverheadGas())
  entries.push({
    kind: KIND_BY_SELF,
    target: Fr.ZERO,
    selector: await selectorField(claimFpcArtifact, "gift_voucher"),
    max_fee: pricedFee(mGift, maxFeePerGas),
  })
  return entries
}

function assertGiftRailSpec(spec: RailSpec): void {
  if (spec.gate === "none" && spec.refillPeriod !== 0n) {
    throw new Error(`ClaimFPC rail "${spec.name}" has no gate, so it must never refill`)
  }
}

async function assertGateNoneIsFree(artifact: ContractArtifact): Promise<void> {
  for (const fn of artifact.functions) {
    const selector = await FunctionSelector.fromNameAndParameters(fn.name, fn.parameters)
    if (selector.toField().equals(new Fr(CLAIM_FPC_GATE_NONE))) {
      throw new Error(`ClaimFPC function "${fn.name}" has the selector reserved for GATE_NONE`)
    }
  }
}

export async function buildClaimFpcConfig(inputs: ClaimFpcConfigInputs) {
  const { l1, registry, namePortal, factory, chainId, domainOwnerPubKey } = inputs

  const implementation =
    inputs.implementation ??
    ((await l1.readContract({
      address: factory,
      abi: FACTORY_IMPLEMENTATION_ABI,
      functionName: "implementation",
    })) as Hex)

  const separator = toBytes(
    domainSeparator({
      domain: { name: "Oxide NameRegistry", version: "1", chainId, verifyingContract: registry },
    }),
  )
  const ownerPub = toBytes(domainOwnerPubKey)
  if (ownerPub.length !== 65 || ownerPub[0] !== 0x04) {
    throw new Error(
      `domain owner public key must be 65 bytes uncompressed (0x04 || x || y), got ${ownerPub.length}`,
    )
  }
  const [xHi, xLo] = bytes32ToFieldPair(ownerPub.slice(1, 33))
  const [yHi, yLo] = bytes32ToFieldPair(ownerPub.slice(33, 65))
  const [sepHi, sepLo] = bytes32ToFieldPair(separator)

  const specs = inputs.rails ?? CLAIM_FPC_RAILS
  await assertGateNoneIsFree(inputs.claimFpcArtifact)
  const configured: ClaimFpcRail[] = []
  const manifestRails: ClaimFpcRailPolicySpec[] = []
  for (const spec of specs) {
    assertGiftRailSpec(spec)
    const policy = await buildClaimFpcPolicy(
      await buildClaimFpcRailEntries(
        spec,
        inputs.surface,
        inputs.claimFpcArtifact,
        inputs.maxFeePerGas,
      ),
      inputs.maxFeePerGas,
    )
    configured.push({
      gate_selector: (await gateSelector(inputs.claimFpcArtifact, spec.gate)).toField(),
      policy_root: policy.root,
      max_tx: spec.maxTx,
      refill_period: spec.refillPeriod,
    })
    manifestRails.push({ name: spec.name, gate: spec.gate, policy })
  }

  const config: ClaimFpcConfig = {
    domain_owner_pub_key_x_hi: xHi,
    domain_owner_pub_key_x_lo: xLo,
    domain_owner_pub_key_y_hi: yHi,
    domain_owner_pub_key_y_lo: yLo,
    registry_domain_separator_hi: sepHi,
    registry_domain_separator_lo: sepLo,
    factory_address: new Fr(BigInt(factory)),
    implementation_address: new Fr(BigInt(implementation)),
    name_portal_address: new Fr(BigInt(namePortal)),
    max_fee_per_da_gas: inputs.maxFeePerGas,
    max_fee_per_l2_gas: inputs.maxFeePerGas,
    rails: padClaimFpcRails(configured),
    claim_secret: new Fr(PORTAL_CONSTANT_SECRET),
  }
  return {
    config,
    policyManifest: serializeClaimFpcPolicyManifest(manifestRails, inputs.maxFeePerGas),
  }
}

export function resolveClaimFpcPerCallPins(
  tuple: OxideEnvTuple,
): Pick<ClaimFpcPerCallPolicyInputs, "token" | "sipa"> {
  if (!tuple.registry || !tuple.l2Token || !tuple.l2Broadcaster) {
    throw new Error(
      "oxide manifest lacks the per-call policy surface (registry / l2Token / l2Broadcaster) — " +
        "a per-call ClaimFPC policy cannot pin its token and broadcast entries without it",
    )
  }
  return {
    token: AztecAddress.fromStringUnsafe(tuple.l2Token),
    sipa: { broadcaster: AztecAddress.fromStringUnsafe(tuple.l2Broadcaster) },
  }
}

export { loadOxideTupleForDeploy } from "./oxideEnv.js"

export async function resolveDomainOwnerPubKey(opts: { accountServiceUrl?: string }): Promise<Hex> {
  const pinned = process.env.CLAIM_FPC_DOMAIN_OWNER_PUBKEY
  if (pinned) return pinned as Hex

  const kmsKeyArn = process.env.CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN
  if (kmsKeyArn) return kmsPublicKey(kmsKeyArn)

  const privateKey = process.env.OXIDE_ACCOUNT_DOMAIN_OWNER_PRIVATE_KEY
  if (privateKey) return privateKeyToAccount(privateKey as Hex).publicKey

  if (opts.accountServiceUrl) {
    const response = await fetch(`${opts.accountServiceUrl}/domain/info`)
    if (!response.ok) {
      throw new Error(`account-service /domain/info HTTP ${response.status}`)
    }
    const info = (await response.json()) as { domainOwnerPubKey?: string }
    if (info.domainOwnerPubKey) return info.domainOwnerPubKey as Hex
  }

  throw new Error(
    "cannot resolve the domain owner public key — set CLAIM_FPC_DOMAIN_OWNER_PUBKEY or " +
      "CLAIM_FPC_DOMAIN_OWNER_KMS_KEY_ARN, or point ACCOUNT_SERVICE_URL at an account-service " +
      "whose /domain/info exposes it",
  )
}

async function kmsPublicKey(keyArn: string): Promise<Hex> {
  const region = process.env.AWS_REGION ?? /^arn:aws:kms:([a-z0-9-]+):/.exec(keyArn)?.[1]
  const resp = await new KMSClient({ region }).send(new GetPublicKeyCommand({ KeyId: keyArn }))
  if (!resp.PublicKey) throw new Error(`KMS GetPublicKey(${keyArn}) returned no PublicKey`)
  if (resp.KeySpec !== "ECC_SECG_P256K1") {
    throw new Error(
      `KMS key ${keyArn} has KeySpec ${resp.KeySpec ?? "unknown"}, expected ECC_SECG_P256K1`,
    )
  }
  const spki = Buffer.from(resp.PublicKey)
  if (spki.length < 65 || spki[spki.length - 65] !== 0x04) {
    throw new Error(`KMS key ${keyArn}: SPKI is not an uncompressed secp256k1 point`)
  }
  return `0x04${spki.subarray(spki.length - 64).toString("hex")}` as Hex
}

export function readEnvValue(file: string, key: string): string | undefined {
  try {
    const line = readFileSync(file, "utf8")
      .split("\n")
      .find((l) => l.startsWith(`${key}=`))
    return line
      ?.slice(key.length + 1)
      .trim()
      .replace(/^"|"$/g, "")
  } catch {
    return undefined
  }
}

export function assertClaimFpcConfigMatches(
  intended: Record<string, unknown>,
  onchain: Record<string, unknown>,
  fpcAddress: AztecAddress,
): void {
  const scalar = (value: unknown): bigint => {
    if (typeof value === "bigint") return value
    if (typeof value === "number") return BigInt(value)
    const asObject = value as { toBigInt?: () => bigint; toString: () => string }
    if (typeof asObject?.toBigInt === "function") return asObject.toBigInt()
    return BigInt(asObject.toString())
  }
  const normalize = (value: unknown): string => {
    if (Array.isArray(value)) return `[${value.map(normalize).join(",")}]`
    const isStruct =
      value !== null &&
      typeof value === "object" &&
      typeof (value as { toBigInt?: unknown }).toBigInt !== "function"
    if (isStruct) {
      const record = value as Record<string, unknown>
      return `{${Object.keys(record)
        .sort()
        .map((key) => `${key}:${normalize(record[key])}`)
        .join(",")}}`
    }
    return scalar(value).toString()
  }
  const drifted = Object.keys(intended).filter(
    (key) => normalize(intended[key]) !== normalize(onchain[key]),
  )
  if (drifted.length > 0) {
    const asAddress = (value: unknown) => `0x${scalar(value).toString(16).padStart(40, "0")}`
    const factoryDetail = drifted.includes("factory_address")
      ? ` The manifest's factory is ${asAddress(intended.factory_address)} but this instance is ` +
        `bound to ${asAddress(onchain.factory_address)}; a factory move needs a coordinated ` +
        `roll — a fresh salt in the bridge's ClaimFPC seed, an FPC funder redeploy, and a new instance.`
      : ""
    throw new Error(
      `ClaimFPC at ${fpcAddress.toString()} is already configured and its config drifted ` +
        `(${drifted.join(
          ", ",
        )}) — configure is one-shot, so a new config needs a fresh instance: bump the salt in the bridge's ClaimFPC seed (packages/tooling/l1-deployer/environments/deployments/seeds/<env>/claim-fpcs/).` +
        factoryDetail,
    )
  }
}
