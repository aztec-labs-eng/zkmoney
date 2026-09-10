import { createMetadataMigrationSession, pubkeyToR1KeyArg } from "@obsidion/front-core"
import {
  createLocalMetadataMigrationSource,
  quoteLiveMigrationProcessorTip,
  type ContractService,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"
import type { OxideEnvTuple } from "@obsidion/core/types"
import type { Address } from "viem"
import { getConfig } from "../../config/env"
import { l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { getActiveStorageId } from "../../platform/storage/activeStorage"
import { webStorage } from "../../platform/storage/WebStorageAdapter"
import { SessionChangedError } from "../../platform/auth/sessionErrors"
import { collectOnboardingKeys } from "../onboarding/oxideOnboarding"
import { claimSponsorContext } from "../onboarding/accountSetup"
import { RAIL_REGISTERED } from "../onboarding/rails"
import { historicTokenContext } from "./historicTokenContext"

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
  const sourceContext = hasSource
    ? await historicTokenContext(params.wallet, params.account, params.historic)
    : undefined
  const sourceToken = sourceContext?.tokenService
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
      signChallenge: (digest) => {
        checkSession()
        return getAuthService().signMetadataChallenge(digest)
      },
    },
    source: async (context, batches) => {
      if (!sourceToken)
        return {
          identity: "no-source-deployment",
          state: async () => "empty" as const,
          prepare: async () => {
            throw new Error("This migration requires external funding")
          },
          restore: async () => {
            throw new Error("This migration has no source refund")
          },
          fund: async () => {},
          recoverRemaining: async () => {},
          remainingComplete: async () => true,
        }
      return createLocalMetadataMigrationSource({
        client,
        wallet: params.wallet,
        teeSigner: sourceContext!.teeSigner,
        // Historic deployments supported by this migration predate the current Pool encoder.
        sourcePoolAbi: "legacy-floors",
        subsidyManager: requireTupleField(params.historic, "withdrawalSubsidyManager") as Address,
        account: params.account,
        batches,
        selfResolver: context.selfResolver,
        broadcaster: context.broadcaster,
        registered: context.registered,
        source: {
          portal: params.historic.portal as Address,
          pool: requireTupleField(params.historic, "pool") as Address,
          tokenService: sourceToken,
        },
        destination: {
          portal: params.current.portal as Address,
          pool: requireTupleField(params.current, "pool") as Address,
          factory: requireTupleField(params.current, "sipaFactory") as Address,
          rollupVersion: BigInt(params.current.rollupVersion),
          tokenService: params.toTokenService,
        },
        quoteProcessorTip: () =>
          quoteLiveMigrationProcessorTip(
            client,
            requireTupleField(params.historic, "withdrawalSubsidyManager") as Address,
            params.historic.portal as Address,
          ),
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
