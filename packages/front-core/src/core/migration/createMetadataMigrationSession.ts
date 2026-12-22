import type { Fr } from "@aztec-labs/aztec.js/fields"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  MetadataMigrationService,
  readBridgeDestination,
  metadataMigrationContext,
  readNameClaimLog,
  accountRecordState as readAccountRecordState,
  SipaSelfResolver,
  selectManifestResolverOperator,
  type ContractService,
  type ObsidionAccount,
  type AccountRecordState,
  type ObsidionWallet,
  type TokenService,
  type MetadataMigrationServiceOptions,
  type MetadataMigrationSource,
  type RefundChallengeSigner,
} from "@obsidion/sdk"
import { OxidePortalContract } from "@oxide/l1-contracts/oxide_portal.js"
import type { R1PublicKeyArg } from "@obsidion/l1-contracts/account.js"
import { toBytes, toHex, type Address, type Hex, type PublicClient } from "viem"
import { deriveBootstrapKey, selfSipaResolverKeys } from "../../oxide/oxideAccountKeys"
import { toWebAuthnAuthArg, type PasskeySignResult } from "../../oxide/oxideWebAuthn"
import {
  metadataMigrationBinding,
  registrationKeyProof,
} from "../../oxide/metadataMigrationBinding"
import type { DeploymentScans } from "../../oxide/resolverOperatorRecords"
import type { IStorageAdapter, StorageLock } from "../storages/adapter"
import {
  claimedSweepsTotal,
  directDepositKey,
  type SipaDeposits,
} from "../../engine/deposits/sipaDeposits"
import { MetadataMigrationController } from "./MetadataMigrationController"
import type { MetadataMigrationSteps } from "./metadataMigrationFlow"
import { MigrationFundingStore } from "./MigrationFundingStore"
import {
  ApprovalGate,
  approvalsPrefix,
  savedChallengeSigner,
  webAuthnAssertionCodec,
} from "./savedApprovals"
import type { UpgradeActivity } from "./upgradeActivity"
import { bestEffort, WalletError } from "../../engine/errors"

export interface MetadataMigrationSessionOptions {
  wallet: ObsidionWallet
  account: ObsidionAccount
  contracts: ContractService
  tokenService: TokenService
  current: OxideEnvTuple
  metadataCurrent?: OxideEnvTuple
  recoveryOnly?: boolean
  secretKey: Fr
  client: PublicClient
  scans: DeploymentScans
  // eslint-disable-next-line local/legacy-store -- ZKM-1625
  storage: Pick<IStorageAdapter, "getItem" | "setItem">
  lock: StorageLock
  key: string
  passkey: {
    publicKey: R1PublicKeyArg
    signChallenge(challenge: Hex, opts?: { signal?: AbortSignal }): Promise<PasskeySignResult>
  }
  activity?: UpgradeActivity
  deposits: Pick<SipaDeposits, "get">
  holdings?(amount: bigint, anchor: number): Promise<void>
  source(
    context: Pick<
      MetadataMigrationServiceOptions,
      | "registered"
      | "bootstrap"
      | "broadcaster"
      | "selfResolver"
      | "token"
      | "owner"
      | "destination"
    > & {
      tokenService: TokenService
      directDepositClaimed(recipientCommitment: Hex): Promise<bigint>
      reservedCoordinates(): Promise<{ day: number; nonce: number }[]>
      approvalPass<T>(step: () => Promise<T>): Promise<T>
      approvalsOnly(): boolean
    },
    batches: MigrationFundingStore,
    savedRefundSigner: (sign: RefundChallengeSigner) => RefundChallengeSigner,
    beforeSourceApproval?: () => void,
  ): Promise<MetadataMigrationSource>
}

async function accountOwner(
  o: Pick<MetadataMigrationSessionOptions, "client" | "current" | "secretKey">,
) {
  const { createOxideL1Reader, resolveOxideAccountFactory } = await import(
    "../../oxide/oxideRegistrationDeps"
  )
  return createOxideL1Reader(o.client).predictAccountAddress(
    resolveOxideAccountFactory({ tuple: o.current }),
    deriveBootstrapKey(o.secretKey).address,
  )
}

export async function accountRecordState(
  o: Pick<
    MetadataMigrationSessionOptions,
    "account" | "current" | "metadataCurrent" | "secretKey" | "client"
  >,
): Promise<AccountRecordState> {
  const [destination, owner] = await Promise.all([
    readBridgeDestination(o.client, o.metadataCurrent ?? o.current),
    accountOwner(o),
  ])
  return readAccountRecordState(
    o.client,
    destination.metadataRegistry,
    owner,
    o.account.getAddress().toString() as Hex,
    destination.rollupVersion,
  )
}

export async function createMetadataMigrationSession(o: MetadataMigrationSessionOptions) {
  const metadataCurrent = o.metadataCurrent ?? o.current
  const destination = await readBridgeDestination(o.client, metadataCurrent)
  const separateAsset = o.current.portal.toLowerCase() !== metadataCurrent.portal.toLowerCase()
  if (
    separateAsset &&
    [
      "chainId",
      "rollupVersion",
      "forwardingTable",
      "accountMetadataRegistry",
      "sipaFactory",
      "depositSIPAFactory",
      "registrationSIPAFactory",
      "addPasskeySIPAFactory",
    ].some(
      (field) =>
        String(o.current[field as keyof OxideEnvTuple]).toLowerCase() !==
        String(metadataCurrent[field as keyof OxideEnvTuple]).toLowerCase(),
    )
  )
    throw new WalletError(
      "config.invalid",
      "Migration asset and registration must use the same destination deployment",
    )
  const depositDestination = separateAsset
    ? {
        ...destination,
        portal: o.current.portal as Address,
        token: (await new OxidePortalContract(o.client as never, o.current.portal as Hex)
          .getUnderlying()
          .then((asset) => asset.toString())) as Address,
        depositSubsidy: o.current.depositSubsidy as Address,
      }
    : destination
  const records = await o.scans.operatorRecords(destination.metadataRegistry, o.current).read()
  const resolver = selectManifestResolverOperator(records, {
    forwardingTable: destination.forwardingTable,
    resolverOperator: o.current.resolverOperator,
    resolverGatewayUrl: o.current.resolverGatewayUrl,
  })
  const selfResolver = new SipaSelfResolver(selfSipaResolverKeys(o.secretKey))
  const owner = await accountOwner(o)
  const context = {
    ...(await metadataMigrationContext(o.wallet, o.contracts, o.current, o.account.getAddress())),
    selfResolver,
    owner,
    destination,
    tokenService: o.tokenService,
  }
  const bindingWitness = (nameHash: Hex) =>
    metadataMigrationBinding(o.secretKey, o.account.getAddress().toString() as Hex, nameHash)
  const storage = o.activity ? o.activity.reporting(o.key, o.storage) : o.storage
  const approvals = approvalsPrefix(o.key, o.passkey.publicKey)
  const gate = new ApprovalGate()
  const holdings = async (): Promise<boolean> => {
    const store = o.holdings
    if (!store) return true
    return (
      (await bestEffort(
        "balance.unread",
        (async () => {
          const anchor = Number(await o.client.getBlockNumber({ cacheTime: 0 }))
          const amount = await service.holdings()
          if (amount !== undefined) await store(amount, anchor)
          return true
        })(),
      )) ?? false
    )
  }
  const reservedCoordinates = async () => {
    await o.activity?.changed()
    return (o.activity?.items() ?? []).flatMap((item) =>
      item.direct ? [{ day: item.direct.day, nonce: item.direct.nonce }] : [],
    )
  }
  const source = await o.source(
    {
      ...context,
      destination: depositDestination,
      directDepositClaimed: (recipientCommitment) =>
        o.deposits.get(directDepositKey(recipientCommitment)).then(claimedSweepsTotal),
      reservedCoordinates,
      approvalPass: (step) => gate.approvalPass(step),
      approvalsOnly: () => gate.approvalsOnly,
    },
    new MigrationFundingStore(storage, `${o.key}/source`),
    (sign) => savedChallengeSigner(sign, o.storage, approvals, webAuthnAssertionCodec, gate),
    () => gate.check(),
  )
  const signRecordUpdate = async (userOpHash: Hex, expectedStateHash: Hex) =>
    toWebAuthnAuthArg(
      await savedChallengeSigner(
        o.passkey.signChallenge,
        o.storage,
        `${approvals}/record/${expectedStateHash}`,
        undefined,
        gate,
      )(userOpHash),
    )
  const service = new MetadataMigrationService({
    ...context,
    reservedCoordinates,
    destination,
    ...(separateAsset ? { depositDestination } : {}),
    ...(o.recoveryOnly ? { recoveryOnly: true } : {}),
    owner,
    source,
    client: o.client,
    wallet: o.wallet,
    record: {
      l2Address: o.account.getAddress().toString() as Hex,
      rollupVersion: destination.rollupVersion,
      publicKey: selfResolver.userPublicKey,
      resolverOperator: resolver.owner,
    },
    registrationKeyProof: (nameHash: Hex) => registrationKeyProof(o.secretKey, nameHash),
    nameClaim: async () => {
      const claim = await readNameClaimLog(o.client, destination.nameRegistry, owner)
      if (!claim)
        throw new WalletError(
          "migration.nameClaimMissing",
          "No existing name claim is available for migration",
        )
      return {
        kind: "nameClaim",
        ...(await bindingWitness(claim.nameHash)),
        nonce: toBytes(toHex(BigInt(claim.nonce), { size: 32 })),
        deadline: toBytes(toHex(BigInt(claim.deadline), { size: 32 })),
        claimSig: toBytes(claim.signature).slice(0, 64),
      }
    },
    recordPasskey: o.passkey.publicKey,
    signRecordUpdate,
  })
  const steps: MetadataMigrationSteps = {
    waitsForRegistration: !!o.recoveryOnly || !!source.fundsOnly,
    binding: () => service.binding(),
    prepare: (...args) => service.prepare(...args),
    ready: (...args) => service.ready(...args),
    observe: (record) => service.observe(record),
    observeSubmitted: (record) => service.observeSubmitted(record),
    subscribeSubmitted: (...args) => service.subscribeSubmitted(...args),
    repairSubmitted: (...args) => service.repairSubmitted(...args),
    broadcast: (...args) => service.broadcast(...args),
    subscribe: (...args) => service.subscribe(...args),
    recoverRemaining: (...args) => service.recoverRemaining(...args),
    reconcileRemaining: (...args) => service.reconcileRemaining(...args),
  }
  return {
    service,
    source,
    controller: new MetadataMigrationController(storage, steps, o.key, o.lock, gate),
    holdings,
    fundsOnly: !!source.fundsOnly,
  }
}
