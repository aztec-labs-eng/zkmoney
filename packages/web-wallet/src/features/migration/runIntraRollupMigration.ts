/**
 * Drive `IntraRollupMigrationService.migrate` from the web wallet: burn notes on a historic
 * l2Token to a self-resolved deployment-B SIPA, wait for the relayers, claim on the live token.
 * Never signs L1 — sandbox injects only the L1→L2 wait.
 */
import { AztecAddress } from "@aztec/aztec.js/addresses"
import type { Fr } from "@aztec/aztec.js/fields"
import type { OxideEnvTuple } from "@obsidion/core/types"
import { deriveStealthKey } from "@obsidion/front-core"
import {
  fetchSipaResolverRecords,
  IntraRollupMigrationService,
  Network,
  resolverSelectionPolicy,
  selectManifestSipaResolver,
  SipaSelfResolver,
  TokenService,
  waitForSandboxL1ToL2Message,
  type ContractService,
  type IntraRollupMigrationResult,
  type ObsidionAccount,
  type ObsidionWallet,
  type TeeSigner,
} from "@obsidion/sdk"
import type { Hex } from "viem"
import { getConfig } from "../../config/env"
import { l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { claimSponsorContext } from "../onboarding/accountSetup"
import { getSipaDepositGateway } from "../deposit/sipaGateway"

export async function runIntraRollupMigration(params: {
  wallet: ObsidionWallet
  account: ObsidionAccount
  contractService: ContractService
  toTokenService: TokenService
  historic: OxideEnvTuple
  current: OxideEnvTuple
  teeSigner?: TeeSigner
}): Promise<IntraRollupMigrationResult> {
  const config = getConfig()
  const publicClient = l1PublicClient(config)
  const msk = await getAuthService().getSecretKey()
  if (!msk) throw new Error("wallet is locked")

  const records = await fetchSipaResolverRecords(
    publicClient,
    requireTupleField(params.current, "registry") as Hex,
  )
  const resolver = selectManifestSipaResolver(records, {
    pool: requireTupleField(params.current, "pool"),
    depositFeeStore: requireTupleField(params.current, "depositFeeStore"),
    resolverGatewayUrl: params.current.resolverGatewayUrl,
    ...resolverSelectionPolicy(config.network),
  })
  const selfResolver = new SipaSelfResolver(
    deriveStealthKey(msk).scalar,
    resolver.resolverPublicKey,
  )

  const fromTokenService = await TokenService.create(
    params.wallet,
    params.account,
    AztecAddress.fromStringUnsafe(params.historic.l2Token),
    params.teeSigner,
  )

  const migration = new IntraRollupMigrationService({
    node: params.wallet.node as never,
    fromTokenService,
    toTokenService: params.toTokenService,
    from: { portal: params.historic.portal as Hex },
    selfResolver,
    to: {
      portal: requireTupleField(params.current, "portal") as Hex,
      accountRegistry: requireTupleField(params.current, "registry") as Hex,
      pool: requireTupleField(params.current, "pool") as Hex,
      depositFeeStore: requireTupleField(params.current, "depositFeeStore") as Hex,
    },
    publicClient,
  })

  const [resolveSpendMetadata, resolveDepositSpendMetadata] = await Promise.all([
    params.account.makeSpendMetadataResolver(),
    params.account.makeDepositSpendMetadataResolver(),
  ])

  return migration.migrate({
    account: params.account,
    broadcastSipa: (sipa) =>
      getSipaDepositGateway().broadcastResolvedSipa(params.wallet, params.contractService, sipa),
    // Selects the retired FPC whose policy pins the historic token. Built lazily — the broadcast
    // above may have just initialized the account, and the subscribe leg is per-FPC.
    sponsor: () =>
      claimSponsorContext(
        { wallet: params.wallet, account: params.account, contractService: params.contractService },
        { register: true, targets: [AztecAddress.fromStringUnsafe(params.historic.l2Token)] },
      ),
    resolveSpendMetadata,
    resolveDepositSpendMetadata,
    waitForL1ToL2Message:
      config.network === Network.SANDBOX
        ? (messageHash: Fr, timeoutSeconds: number) =>
            waitForSandboxL1ToL2Message(params.wallet, params.account, messageHash, {
              timeoutSeconds,
            })
        : undefined,
  })
}
