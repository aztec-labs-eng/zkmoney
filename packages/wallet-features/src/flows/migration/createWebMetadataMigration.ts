import { bestEffortSync, WalletError } from "@obsidion/core/errors"
import {
  accountRecordState,
  collectOnboardingKeys,
  createMetadataMigrationSession,
  portalContract,
  pubkeyToR1KeyArg,
  savingsValue,
  sharePriceAt,
  UpgradeActivity,
  type ChainReads,
  type KeyedSession,
  type MetadataMigrationSessionOptions,
  type Page,
  type OpenSourceChain,
  type ReadonlyStore,
  type SipaDeposits,
} from "@obsidion/front-core/headless"
import {
  createLocalMetadataMigrationSource,
  FrozenMetadataMigrationSource,
  FrozenWithdrawalSource,
  frozenRuntimeFromSourceGeneration,
  migrationRouteFor,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"
import type { FrozenDepositDescriptor, OxideEnvTuple } from "@obsidion/core/types"
import type { Address } from "viem"
import { historicTokenContext, type TeeSigners } from "./historicTokenContext"
import { sourceFrozenEscrows, sourceLinkRows, type LinkSession } from "./sourceFrozenEscrows"
import { sourceSavingsDeposits } from "./sourceSavingsDeposits"
import { sourceSweptDeposits } from "./sourceSipaSources"
import { oldVersionScope } from "./oldVersionBalance"
import type { UpgradeLockPage } from "./upgradeLock"
import { FREEZE_POLL_MS, pause } from "./freezeWatch"

const sessionChanged = () =>
  new WalletError("account.sessionChanged", "the session changed while the passkey prompt was open")

export const webMetadataMigrationKey = (
  current: OxideEnvTuple,
  historic: OxideEnvTuple,
  account: ObsidionAccount,
) =>
  `metadata-migration/${current.portal.toLowerCase()}/${historic.portal.toLowerCase()}/${account.getAddress()}`

export async function webAccountRecordState(
  session: KeyedSession & { page: Pick<Page, "chain" | "platform"> },
  account: ObsidionAccount,
) {
  const { chain: pageChain } = session.page
  const [keys, current, metadataCurrent] = await Promise.all([
    collectOnboardingKeys(session, account),
    pageChain.oxideTuple.read(),
    pageChain.feeTokenBridgeTuple.read(),
  ])
  return accountRecordState({
    account,
    current,
    metadataCurrent,
    secretKey: keys.secretKey,
    client: pageChain.l1MulticallClient(),
  })
}

export type MigrationAuth = KeyedSession["auth"] & {
  signMetadataChallenge: MetadataMigrationSessionOptions["passkey"]["signChallenge"]
}

export type MigrationSession = LinkSession & {
  page: Page &
    UpgradeLockPage & { chain: Pick<ChainReads, "holdings" | "holdingPrice"> & TeeSigners }
  device: ReadonlyStore<{ credentialId?: string | null }>
}

export interface MigrationSteps {
  session: typeof createMetadataMigrationSession
}

const FRONT_CORE_STEPS: MigrationSteps = { session: createMetadataMigrationSession }

export async function createWebMetadataMigration(params: {
  wallet: ObsidionWallet
  account: ObsidionAccount
  deposits: Pick<SipaDeposits, "get">
  auth: MigrationAuth
  own: MigrationSession
  sourceChain: OpenSourceChain
  handle: string | undefined
  contractService: ContractService
  toTokenService: TokenService
  historic: OxideEnvTuple
  current: OxideEnvTuple
  recoveryOnly?: boolean
  withdrawal?: boolean
  tipRecipient?: Address
  extraDeposits?: FrozenDepositDescriptor[]
  steps?: MigrationSteps
}) {
  const { config, chain: pageChain, platform } = params.own.page
  const client = pageChain.l1MulticallClient()
  const keys = await collectOnboardingKeys({ auth: params.auth }, params.account)
  const { own } = params
  const storageId = own.namespace.id
  const balances = own.balanceStore
  const { credentialId } = own.device.get()
  if (!storageId || !balances || !platform.session.stillCommitted(own)) throw sessionChanged()
  const checkSession = () => {
    if (!platform.session.stillCommitted(own) || own.device.get().credentialId !== credentialId) {
      throw sessionChanged()
    }
  }
  const key = webMetadataMigrationKey(params.current, params.historic, params.account)
  const hasSource = params.historic.portal.toLowerCase() !== params.current.portal.toLowerCase()
  const chain = hasSource
    ? await params.sourceChain(
        { wallet: params.wallet, account: params.account },
        params.current,
        params.historic,
      )
    : undefined
  const sourceContext =
    chain?.kind === "pxe"
      ? await historicTokenContext(pageChain, chain.wallet, chain.account, params.historic)
      : undefined
  const depositDescriptors = async () => {
    const scan = {
      page: own.page,
      chain: chain!,
      tuple: params.historic,
      publicClient: client,
      masterSecret: keys.secretKey,
      scanHead: await client.getBlockNumber({ cacheTime: 0 }),
      handle: params.handle,
    }
    const [sipas, savings] = await Promise.all([
      sourceSweptDeposits(scan),
      sourceSavingsDeposits({
        ...scan,
        sourceTuples: [params.historic, ...(await pageChain.retiredRollupSources.read())],
      }),
    ])
    const all = [...sipas.descriptors, ...savings, ...(params.extraDeposits ?? [])]
    return [...new Map(all.map((d) => [d.messageKey, d])).values()]
  }
  const usableRoute = async (destinationPortal: Address, operationExecutor: Address) => {
    const { deployment } = await pageChain.oxideDeployment.read().catch((error) => {
      throw new WalletError("config.unread", "The oxide manifest could not be read", {
        cause: error,
      })
    })
    return (
      bestEffortSync(
        "migration.routeUnusable",
        () => {
          try {
            const route = migrationRouteFor(
              deployment,
              params.historic.portal as Address,
              destinationPortal,
              operationExecutor,
            )
            return { deployment, route }
          } catch (error) {
            throw new WalletError("migration.routeUnusable", params.historic.portal, {
              cause: error,
            })
          }
        },
        undefined,
      ) ?? { deployment: undefined, route: undefined }
    )
  }
  const paylinkRows = () => sourceLinkRows({ tuple: params.historic, current: params.current, own })
  const lockName = `${storageId}/${key}`
  const lock = <T>(fn: () => Promise<T>) =>
    platform.storage.locks.hold(lockName, async () => {
      checkSession()
      return fn()
    })
  const lockNow = <T>(fn: () => Promise<T>) =>
    platform.storage.locks.holdIfFree(lockName, async (held) => {
      if (!held) throw new WalletError("migration.sourceBusy")
      checkSession()
      return fn()
    })
  const session = await (params.steps ?? FRONT_CORE_STEPS).session({
    wallet: params.wallet,
    account: params.account,
    contracts: params.contractService,
    tokenService: params.toTokenService,
    current: params.current,
    metadataCurrent: await pageChain.feeTokenBridgeTuple.read().catch((error) => {
      throw new WalletError("config.unread", "The oxide manifest could not be read", {
        cause: error,
      })
    }),
    ...(params.recoveryOnly ? { recoveryOnly: true } : {}),
    client,
    scans: pageChain.scans,
    secretKey: keys.secretKey,
    key,
    activity: UpgradeActivity.get(platform.storage.account),
    deposits: params.deposits,
    holdings: async (amount, anchor) => {
      checkSession()
      const value =
        params.current.portal.toLowerCase() === config.oxideProfile.portal.toLowerCase()
          ? amount
          : savingsValue(amount, await sharePriceAt(pageChain, params.current.portal))
      checkSession()
      await balances.write(
        oldVersionScope(
          params.own.page,
          params.historic.portal,
          params.account.getAddress().toString(),
        ),
        params.historic.l2Token,
        value,
        anchor,
      )
    },
    storage: {
      getItem: async (key) => {
        checkSession()
        return platform.storage.account.getItem(key)
      },
      setItem: async (key, value) => {
        checkSession()
        await platform.storage.account.setItem(key, value)
      },
    },
    lock,
    passkey: {
      publicKey: pubkeyToR1KeyArg(keys.pubkeyHex),
      signChallenge: (digest, opts) => {
        checkSession()
        return params.auth.signMetadataChallenge(digest, opts)
      },
    },
    source: async (context, batches, savedRefundSigner, beforeSourceApproval) => {
      if (chain?.kind === "generation") {
        const { route } = await usableRoute(
          context.destination.portal,
          context.destination.operationExecutor,
        )
        if (!route && !params.withdrawal)
          throw new WalletError(
            "migration.noRoute",
            `The new version lists no migration route for ${params.historic.portal} yet`,
          )
        const generation = await chain.session.refundRuntime({
          tuple: params.historic,
          tipRecipient: params.tipRecipient ?? context.destination.operationExecutor,
          depositDescriptors,
          paylinkRows,
        })
        const runtime = {
          ...generation,
          build: (...args: Parameters<typeof generation.build>) =>
            platform.generations.withSigner(
              (sign) => {
                const saved = savedRefundSigner((challenge) => sign(challenge))
                return (challenge) => saved(Buffer.from(challenge))
              },
              () => generation.build(...args),
            ),
        }
        const asset = await portalContract(client, context.destination.portal).getUnderlying()
        const opened = {
          ...context,
          client,
          wallet: params.wallet,
          batches,
          runtime: frozenRuntimeFromSourceGeneration(
            runtime,
            beforeSourceApproval,
            route && { route, client },
          ),
          destinationAsset: asset.toString() as Address,
        }
        return params.withdrawal
          ? new FrozenWithdrawalSource(opened)
          : new FrozenMetadataMigrationSource(opened)
      }
      if (!sourceContext)
        return {
          identity: "no-source-deployment",
          state: async () => "empty" as const,
          recoverRemaining: async () => {},
          remainingComplete: async () => true,
        }
      return createLocalMetadataMigrationSource({
        ...context,
        client,
        wallet: params.wallet,
        teeSigner: sourceContext.teeSigner,
        account: params.account,
        batches,
        destinationDeployment: (
          await usableRoute(context.destination.portal, context.destination.operationExecutor)
        ).deployment,
        wrapRefundSigner: savedRefundSigner,
        startProver: platform.startProver,
        source: { tuple: params.historic, tokenService: sourceContext.tokenService },
        sourceChain: chain?.kind === "pxe" ? chain : undefined,
        depositDescriptors,
        withdrawal: params.withdrawal,
        tipRecipient: params.tipRecipient,
        escrows: async () =>
          sourceFrozenEscrows({
            chain:
              chain?.kind === "pxe" ? chain : { wallet: params.wallet, account: params.account },
            contractService: params.contractService,
            tuple: params.historic,
            masterSecret: keys.secretKey,
            rows: await paylinkRows(),
          }),
      })
    },
  })
  return { ...session, lock, lockNow }
}

export async function createWebMetadataMigrationQuietly(
  params: Parameters<typeof createWebMetadataMigration>[0],
  signal: AbortSignal,
  retryMs = FREEZE_POLL_MS,
  onUnavailable?: () => void,
): ReturnType<typeof createWebMetadataMigration> {
  for (;;) {
    try {
      return await createWebMetadataMigration(params)
    } catch (error) {
      if (!(error instanceof WalletError && error.code === "config.unread") || signal.aborted)
        throw error
      console.warn("[migration] the manifest could not be read; trying again:", error)
      onUnavailable?.()
      await pause(retryMs, signal)
    }
  }
}
