import {
  createMetadataMigrationSession,
  pubkeyToR1KeyArg,
  UpgradeActivity,
} from "@obsidion/front-core"
import {
  createLocalMetadataMigrationSource,
  FrozenMetadataMigrationSource,
  frozenRuntimeFromSourceGeneration,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address } from "viem"
import { getConfig } from "../../config/env"
import { l1PublicClient } from "../../config/oxideTuple"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { getActiveStorageId } from "../../platform/storage/activeStorage"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { SessionChangedError } from "../../platform/auth/sessionErrors"
import { collectOnboardingKeys } from "../onboarding/oxideOnboarding"
import { claimSponsorContext } from "../onboarding/claimSponsorship"
import { RAIL_REGISTERED } from "../onboarding/rails"
import { portalContract } from "../token/oxideToken"
import { historicTokenContext, sourceChain } from "./historicTokenContext"
import { sourceSweptDeposits } from "./sourceSipaSources"

export const webMetadataMigrationKey = (
  current: OxideEnvTuple,
  historic: OxideEnvTuple,
  account: ObsidionAccount,
) =>
  `metadata-migration/${current.portal.toLowerCase()}/${historic.portal.toLowerCase()}/${account.getAddress()}`

/** Browser signing and storage adapters around the shared durable migration session. */
export async function createWebMetadataMigration(params: {
  wallet: ObsidionWallet
  account: ObsidionAccount
  contractService: ContractService
  toTokenService: TokenService
  historic: OxideEnvTuple
  current: OxideEnvTuple
}) {
  const config = getConfig()
  const client = l1PublicClient(config)
  const keys = await collectOnboardingKeys(params.account)
  const storageId = getActiveStorageId()
  if (!storageId) throw new SessionChangedError()
  const checkSession = () => {
    if (getActiveStorageId() !== storageId) throw new SessionChangedError()
  }
  const key = webMetadataMigrationKey(params.current, params.historic, params.account)
  const hasSource = params.historic.portal.toLowerCase() !== params.current.portal.toLowerCase()
  const chain = hasSource
    ? await sourceChain(
        { wallet: params.wallet, account: params.account },
        params.current,
        params.historic,
      )
    : undefined
  const sourceContext =
    chain?.kind === "pxe"
      ? await historicTokenContext(chain.wallet, chain.account, params.historic)
      : undefined
  const depositDescriptors = async () =>
    (
      await sourceSweptDeposits({
        chain: chain!,
        tuple: params.historic,
        current: params.current,
        publicClient: client,
        masterSecret: keys.secretKey,
        scanHead: await client.getBlockNumber({ cacheTime: 0 }),
      })
    ).descriptors
  return createMetadataMigrationSession({
    wallet: params.wallet,
    account: params.account,
    contracts: params.contractService,
    tokenService: params.toTokenService,
    current: params.current,
    network: config.network,
    client,
    secretKey: keys.secretKey,
    key,
    activity: UpgradeActivity.get(webStorage),
    storage: {
      getItem: async (key) => {
        checkSession()
        return webStorage.getItem(key)
      },
      setItem: async (key, value) => {
        checkSession()
        await webStorage.setItem(key, value)
      },
    },
    lock: (fn) =>
      navigator.locks.request(`${storageId}/${key}`, async () => {
        checkSession()
        return fn()
      }),
    passkey: {
      publicKey: pubkeyToR1KeyArg(keys.pubkeyHex),
      signChallenge: (digest, opts) => {
        checkSession()
        return getAuthService().signMetadataChallenge(digest, opts)
      },
    },
    source: async (context, batches, savedRefundSigner) => {
      if (chain?.kind === "generation") {
        const executor = params.historic.plainWithdrawalExecutor
        if (!executor) throw new Error("The frozen source has no withdrawal executor")
        const runtime = await chain.session.refundRuntime({
          tuple: params.historic,
          tipRecipient: context.destination.operationExecutor,
          depositDescriptors,
        })
        const asset = await portalContract(client, context.destination.portal).getUnderlying()
        return new FrozenMetadataMigrationSource({
          ...context,
          client,
          wallet: params.wallet,
          batches,
          runtime: frozenRuntimeFromSourceGeneration(runtime),
          destinationAsset: asset.toString() as Address,
          sourceExecutor: executor as Address,
        })
      }
      if (!sourceContext)
        return {
          identity: "no-source-deployment",
          state: async () => "empty" as const,
          prepare: async () => {
            throw new Error("This upgrade requires external funding")
          },
          restore: async () => {
            throw new Error("This upgrade has no source refund")
          },
          fund: async () => {},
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
        wrapRefundSigner: savedRefundSigner,
        source: { tuple: params.historic, tokenService: sourceContext.tokenService },
        sourceChain: chain?.kind === "pxe" ? chain : undefined,
        depositDescriptors,
        sourceSponsor: () =>
          claimSponsorContext(
            {
              wallet: params.wallet,
              account: params.account,
              contractService: params.contractService,
            },
            RAIL_REGISTERED,
            { tuple: params.historic },
          ),
      })
    },
  })
}
