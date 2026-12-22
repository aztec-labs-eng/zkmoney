import type { Address, Hex, PublicClient } from "viem"
import { Fr } from "@aztec-labs/foundation/curves/bn254"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import { AztecAddress } from "@aztec-labs/stdlib/aztec-address"
import { type SipaDeployArgs, predictSIPA } from "@obsidion/l1-contracts/sipa_factory.js"
import {
  NamePortalAbi,
  OxideAccountAbi,
  OxideAccountFactoryAbi,
} from "@obsidion/l1-contracts/artifacts.js"
import { getAccountNonce } from "@obsidion/l1-contracts/entrypoint.js"
import { getAuthKeys, predictAccountAddress } from "@obsidion/l1-contracts/account.js"
import { getUserRecord, hasUserRecord } from "@obsidion/l1-contracts/account_metadata_registry.js"
import {
  readAccountMetadataRegistry,
  readNameOf,
  readRegistrationController,
  readUserAddress,
} from "@obsidion/l1-contracts/name_registry.js"
import { readR1InstallGas } from "@obsidion/l1-contracts/r1_install.js"
import { readIsRegistrationFactory } from "@obsidion/l1-contracts/registration_controller.js"
import type { OxideEnvTuple, RegistrationIntent, RegistrationSchedule } from "@obsidion/core/types"
import { registrationFloor } from "@obsidion/core/constants"
import { requireNonZeroL1Address, sipaIntentToken } from "@obsidion/core/oxide"
import type { DeploymentScans } from "./resolverOperatorRecords"
import { sipaOriginOf, type SipaDeposits } from "../engine/deposits/sipaDeposits"
import {
  MAX_NONCE,
  SipaSelfResolver,
  deriveSharedSecret,
  readDepositFee,
  type SipaRoute,
  isIntentGeneration,
  OxideSipaIntent,
  readRegistrationSIPAImplementation,
  sipaFactoryOf,
  selectManifestResolverOperator,
  type SipaK1Point,
  type SipaResolverOperatorRecord,
} from "@obsidion/sdk"
import { WalletError, bestEffort } from "../engine/errors"
import { logger } from "../utils/logger"

import type {
  BoundedAuthKeys,
  OxideL1Reader,
  OxideRegistrationEnv,
  RegistrationDepositReader,
  RegistrationSipaDeriver,
} from "./oxideRegistration"
import { deriveStealthKey, selfSipaResolverKeys, type FieldLike } from "./oxideAccountKeys"
import {
  encodeRegistrationData,
  encodeUserRecord,
  registrationCommitment,
} from "./oxideRegistrationData"

export async function fetchSignupResolverOperator(
  scans: DeploymentScans,
  tuple: OxideEnvTuple,
): Promise<Address> {
  return (await fetchSignupResolverRecord(scans, tuple)).owner as Address
}

export async function fetchSignupResolverRecord(
  scans: DeploymentScans,
  tuple: OxideEnvTuple,
): Promise<SipaResolverOperatorRecord> {
  const { accountMetadataRegistry, forwardingTable } = tuple
  if (!accountMetadataRegistry || !forwardingTable) {
    throw new WalletError(
      "config.invalid",
      "oxide manifest lacks the resolver-selection surface (accountMetadataRegistry / forwardingTable) — " +
        "signup needs it to record a live resolver operator",
    )
  }
  const records = await scans.operatorRecords(accountMetadataRegistry as Address, tuple).read()
  const record = selectManifestResolverOperator(records, {
    forwardingTable,
    resolverOperator: tuple.resolverOperator,
    resolverGatewayUrl: tuple.resolverGatewayUrl,
  })
  logger.info(
    "[oxideRegistration] signup resolver operator:",
    record.owner,
    `(${records.length} records)`,
  )
  return record
}

export function resolveOxideAccountFactory(deps: { tuple: OxideEnvTuple }): Address {
  return requireNonZeroL1Address(deps.tuple.accountFactory, "accountFactory") as Address
}

export const NO_NAME_PORTAL_RECIPIENT: Hex = `0x${"00".repeat(32)}`

export function oxideEnvFromTuple(
  tuple: OxideEnvTuple,
  opts: {
    resolverOperator: Address
    l1ChainId: number
    accountFactory: Address
    namePortalRecipient: Hex
  },
): OxideRegistrationEnv {
  const { registry, entryPoint, ensDomain } = tuple
  const feeToken = sipaIntentToken(tuple, "registration", tuple.token)
  if (!registry || !opts.accountFactory || !ensDomain || !feeToken) {
    throw new WalletError(
      "config.invalid",
      "oxide manifest lacks the registration shared block (registry / accountFactory / ensDomain / feeToken) — " +
        "deposit registration requires a dev.json-shaped deployment",
    )
  }
  if (!/^\d+$/.test(tuple.rollupVersion ?? "")) {
    throw new WalletError(
      "config.invalid",
      `oxide manifest has a missing or non-numeric rollupVersion ("${tuple.rollupVersion}") — ` +
        "registration needs it to bind the name to the rollup",
    )
  }
  return {
    registry: registry as Address,
    factory: opts.accountFactory,
    entryPoint: entryPoint as Address | undefined,
    ensDomain,
    resolverOperator: opts.resolverOperator,
    rollupVersion: BigInt(tuple.rollupVersion),
    l1ChainId: opts.l1ChainId,
    feeToken: feeToken as Address,
    namePortalRecipient: opts.namePortalRecipient,
  }
}

function registrationDayNonce(nameHash: Hex): { day: number; nonce: number } {
  const n = BigInt(nameHash)
  return { day: Number((n / BigInt(MAX_NONCE)) % 100_000n), nonce: Number(n % BigInt(MAX_NONCE)) }
}

export function legacyRegistrationSalt(
  masterSecret: FieldLike,
  resolverPublicKey: SipaK1Point,
  nameHash: Hex,
): Hex {
  const { day, nonce } = registrationDayNonce(nameHash)
  const scalar = deriveStealthKey(masterSecret).scalar
  return deriveSharedSecret(resolverPublicKey, scalar, day, nonce).toString() as Hex
}

export async function registrationCommitments(
  masterSecret: FieldLike,
  nameHash: Hex,
  l2Address: Hex,
  resolverPublicKeys: readonly SipaK1Point[],
): Promise<{ salt: Hex; commitment: Hex }[]> {
  const { day, nonce } = registrationDayNonce(nameHash)
  const selfResolver = new SipaSelfResolver(selfSipaResolverKeys(masterSecret))
  const recipient = AztecAddress.fromStringUnsafe(l2Address)
  const salts = [
    undefined,
    ...resolverPublicKeys.map((key) => legacyRegistrationSalt(masterSecret, key, nameHash)),
  ]
  const found = await Promise.all(
    salts.map(async (salt) => {
      const resolution = await selfResolver.resolve(
        recipient,
        day,
        nonce,
        EthAddress.ZERO,
        salt === undefined ? undefined : Fr.fromHexString(salt),
      )
      return {
        salt: resolution.messageSecret.toString() as Hex,
        commitment: resolution.recipientHash.toString() as Hex,
      }
    }),
  )
  return [...new Map(found.map((f) => [f.salt, f])).values()]
}

async function acceptedFactory(
  publicClient: PublicClient,
  tuple: OxideEnvTuple,
  sipaFactory: Address,
): Promise<void> {
  const registry = requireNonZeroL1Address(tuple.registry, "registry") as Address
  const controller = await readRegistrationController(publicClient, registry)
  if (!(await readIsRegistrationFactory(publicClient, controller, sipaFactory)))
    throw new WalletError(
      "registration.deploymentMoving",
      `controller ${controller} does not sweep from ${sipaFactory}, the manifest's factory`,
    )
}

export function createRegistrationSipaDeriver(deps: {
  publicClient: PublicClient
  env: OxideRegistrationEnv
  tuple: OxideEnvTuple
  predict?: typeof predictSIPA
  mints?: true
}): RegistrationSipaDeriver {
  const predict = deps.predict ?? predictSIPA
  if (isIntentGeneration(deps.tuple)) {
    throw new WalletError(
      "config.invalid",
      "the deployment has the intent factory, whose registration SIPAs the controller refuses",
    )
  }
  const sipaFactory = sipaFactoryOf(deps.tuple, OxideSipaIntent.Registration)
  const forwardingTable = requireNonZeroL1Address(
    deps.tuple.forwardingTable,
    "forwardingTable",
  ) as Address
  let implementationRead: Promise<Address> | undefined
  const registrationImplementation = () => {
    const read = (implementationRead ??= (
      deps.mints ? acceptedFactory(deps.publicClient, deps.tuple, sipaFactory) : Promise.resolve()
    ).then(() => readRegistrationSIPAImplementation(deps.publicClient, deps.tuple)))
    void bestEffort("unknown", read).then((implementation) => {
      if (implementation === undefined && implementationRead === read)
        implementationRead = undefined
    })
    return read
  }

  return async (input) => {
    const stealth = deriveStealthKey(input.masterSecret)
    const { day, nonce } = registrationDayNonce(input.nameHash)
    const selfResolver = new SipaSelfResolver(selfSipaResolverKeys(input.masterSecret))
    const resolution = await selfResolver.resolve(
      AztecAddress.fromStringUnsafe(input.l2Address),
      day,
      nonce,
      EthAddress.fromString(input.owner),
      input.sharedSecretSalt === undefined ? undefined : Fr.fromHexString(input.sharedSecretSalt),
    )
    const intent: RegistrationIntent = {
      owner: input.owner,
      nameHash: input.nameHash,
      record: {
        l2Address: input.l2Address,
        rollupVersion: deps.env.rollupVersion,
        publicKey: { x: stealth.publicKey.x, y: stealth.publicKey.y },
        resolverOperator: deps.env.resolverOperator,
      },
      fee: input.fee,
      recipientCommitment: resolution.recipientHash.toString() as Hex,
      namePortalRecipient: deps.env.namePortalRecipient,
    }
    const registrationData = encodeRegistrationData(intent)
    const recordData = encodeUserRecord(intent.owner, intent.nameHash, intent.record)
    const registration = registrationCommitment(intent)
    const implementation = await registrationImplementation()
    const sipaArgs: SipaDeployArgs = {
      implementation,
      intentHash: registration,
      recoveryCommitment: resolution.recoveryCommitment.toString() as Hex,
      resweepable: false,
    }
    const sipaAddress = await predict(deps.publicClient, sipaFactory, sipaArgs)
    return {
      sipaAddress,
      recipientCommitment: resolution.recipientHash.toString() as Hex,
      sipaArgs,
      origin: sipaOriginOf(sipaFactory, sipaArgs, {
        recoveryAccount: input.owner,
        accountFactory: deps.env.factory,
        forwardingTable,
      }),
      registrationData,
      recordData,
      registration,
      stealthScalar: stealth.scalar,
      recipient: input.l2Address,
      sharedSecretSalt: resolution.messageSecret.toString() as Hex,
    }
  }
}

const REGISTRATION_IMMUTABLES_ABI = [
  {
    name: "REGISTRATION_MIN",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
  {
    name: "REGISTRATION_FEE",
    type: "function",
    stateMutability: "view",
    inputs: [],
    outputs: [{ type: "uint256" }],
  },
] as const

export function createRegistrationDepositReader(deps: {
  publicClient: PublicClient
  registrationRoute: SipaRoute
  registry: Address
  registrationController?: Address
  termsFor?: (account: string) => { fee: bigint; minDeposit: bigint } | undefined
  store: Pick<SipaDeposits, "get">
}): RegistrationDepositReader {
  const recordOf = (sipa: Address) => deps.store.get(sipa)
  const scheduleHolder = deps.registrationController ?? deps.registry
  let immutables: Promise<RegistrationSchedule | undefined> | undefined
  const registrationImmutables = () =>
    (immutables ??= bestEffort(
      "registration.feeUnread",
      Promise.all([
        deps.publicClient.readContract({
          address: scheduleHolder,
          abi: REGISTRATION_IMMUTABLES_ABI,
          functionName: "REGISTRATION_MIN",
        }),
        deps.publicClient.readContract({
          address: scheduleHolder,
          abi: REGISTRATION_IMMUTABLES_ABI,
          functionName: "REGISTRATION_FEE",
        }),
      ]).then(([min, fee]) => ({ min, fee })),
    ).then((schedule) => {
      if (!schedule) immutables = undefined
      return schedule
    }))
  let sweepFee: Promise<bigint | undefined> | undefined
  const implementationSweepFee = () =>
    (sweepFee ??= bestEffort(
      "registration.feeUnread",
      readDepositFee(deps.publicClient, deps.registrationRoute),
    ).then((fee) => {
      if (fee === undefined) sweepFee = undefined
      return fee
    }))
  return {
    readFunding: async (sipa) => {
      const record = await recordOf(sipa)
      return record?.fundingTxHash
        ? [{ amount: BigInt(record.heldBalance ?? "0"), txHash: record.fundingTxHash }]
        : []
    },
    readBalance: async (sipa) => {
      const record = await recordOf(sipa)
      if (record?.heldBalance === undefined)
        throw new WalletError("balance.unread", `${sipa} not observed yet`)
      return BigInt(record.heldBalance)
    },
    readSweeps: async (sipa) => {
      const record = await recordOf(sipa)
      if (record?.sweeps?.length) return record.sweeps.map((s) => ({ txHash: s.sweepTxHash }))
      return record?.sweepTxHash ? [{ txHash: record.sweepTxHash }] : []
    },
    floor: async (_token, account) => {
      const terms = deps.termsFor?.(account)
      const [schedule, sweep] = await Promise.all([
        terms
          ? Promise.resolve({ min: terms.minDeposit, fee: terms.fee })
          : registrationImmutables(),
        implementationSweepFee(),
      ])
      if (schedule === undefined || sweep === undefined) return undefined
      if (schedule.fee < sweep) return null
      return registrationFloor(schedule)
    },
    scheduleFee: () =>
      registrationImmutables().then((schedule) => {
        if (schedule === undefined)
          throw new WalletError("unknown", "registration schedule unreadable")
        return schedule.fee
      }),
  }
}

export function createOxideL1Reader(publicClient: PublicClient): OxideL1Reader {
  const client = publicClient as Parameters<typeof predictAccountAddress>[0]
  return {
    predictAccountAddress: (factory, bootstrap) =>
      predictAccountAddress(client, factory, bootstrap),
    getAccountNonce: (entryPoint, account) => getAccountNonce(client, entryPoint, account),
    readUserAddress: (registry, nameHash) => readUserAddress(client, registry, nameHash),
    readNameOf: (registry, account) => readNameOf(client, registry, account),
    readAccountMetadataRegistry: (registry) => readAccountMetadataRegistry(client, registry),
    readUserRecord: async (accountMetadataRegistry, account) =>
      (await hasUserRecord(client, accountMetadataRegistry, account))
        ? await getUserRecord(client, accountMetadataRegistry, account)
        : null,
    readR1InstallGas: (registrationSIPA) => readR1InstallGas(client, registrationSIPA),
    getAuthKeys: (account) => getAuthKeys(client, account),
    readAuthKeys: async (account, max) =>
      (await readAuthKeysBounded(publicClient, account, max)).entries,
    readAuthKeysCounted: (account, max) => readAuthKeysBounded(publicClient, account, max),
    getCode: (address) => publicClient.getCode({ address }),
    readNamePortalRegistry: (namePortal) =>
      publicClient.readContract({
        address: namePortal,
        abi: NamePortalAbi,
        functionName: "NAME_REGISTRY",
      }),
    readFactoryImplementation: (accountFactory) =>
      publicClient.readContract({
        address: accountFactory,
        abi: OxideAccountFactoryAbi,
        functionName: "implementation",
      }),
  }
}

async function readAuthKeysBounded(
  publicClient: PublicClient,
  account: Address,
  max: number,
): Promise<BoundedAuthKeys> {
  const authKeyCount = Number(
    await publicClient.readContract({
      address: account,
      abi: OxideAccountAbi,
      functionName: "authKeyCount",
    }),
  )
  if (authKeyCount === 0) return { entries: [], authKeyCount }
  if (authKeyCount <= max) {
    const all = await getAuthKeys(publicClient as Parameters<typeof getAuthKeys>[0], account)
    return { entries: all.slice(0, max), authKeyCount: all.length }
  }
  const entries = await Promise.all(
    Array.from({ length: max }, (_, index) =>
      publicClient.readContract({
        address: account,
        abi: OxideAccountAbi,
        functionName: "getAuthKey",
        args: [BigInt(index)],
      }),
    ),
  )
  return { entries, authKeyCount }
}
