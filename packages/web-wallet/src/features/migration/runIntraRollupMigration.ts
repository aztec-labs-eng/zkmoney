/**
 * Drive `IntraRollupMigrationService.migrate` from the web wallet: burn notes on a historic
 * l2Token to a self-resolved deployment-B SIPA, wait for the relayers, claim on the live token.
 * Never signs L1.
 */
import type { OxideEnvTuple } from "@obsidion/core/types"
import { deploymentScanRange, deriveBootstrapKey, deriveStealthKey } from "@obsidion/front-core"
import {
  fetchSipaResolverOperators,
  IntraRollupMigrationService,
  predictAccountAddress,
  resolverSelectionPolicy,
  selectManifestResolverOperator,
  SipaSelfResolver,
  type ContractService,
  type IntraRollupMigrationResult,
  type ObsidionAccount,
  type ObsidionWallet,
  type TokenService,
} from "@obsidion/sdk"
import type { Hex } from "viem"
import { getConfig } from "../../config/env"
import { l1PublicClient, requireTupleField } from "../../config/oxideTuple"
import { getAuthService } from "../../platform/auth/useAuthenticator"
import { claimSponsorContext } from "../onboarding/claimSponsorship"
import { RAIL_REGISTERED } from "../onboarding/rails"
import { getSipaDepositGateway } from "../deposit/sipaGateway"
import { runUserFlow } from "../provingGate"
import { historicTokenContext } from "./historicTokenContext"

interface MigrationParams {
  wallet: ObsidionWallet
  account: ObsidionAccount
  contractService: ContractService
  toTokenService: TokenService
  historic: OxideEnvTuple
  current: OxideEnvTuple
}

/** A user tx flow: the SIPA pool refill must not prove alongside the migration's broadcast. */
export function runIntraRollupMigration(
  params: MigrationParams,
): Promise<IntraRollupMigrationResult> {
  return runUserFlow(() => migrateFlow(params))
}

async function migrateFlow(params: MigrationParams): Promise<IntraRollupMigrationResult> {
  const config = getConfig()
  const publicClient = l1PublicClient(config)
  const msk = await getAuthService().getSecretKey()
  if (!msk) throw new Error("wallet is locked")

  const records = await fetchSipaResolverOperators(
    publicClient,
    requireTupleField(params.current, "accountMetadataRegistry") as Hex,
    await deploymentScanRange(publicClient, params.current),
  )
  const resolver = selectManifestResolverOperator(records, {
    pool: requireTupleField(params.current, "pool"),
    resolverGatewayUrl: params.current.resolverGatewayUrl,
    ...resolverSelectionPolicy(config.network),
  })
  const selfResolver = new SipaSelfResolver(
    deriveStealthKey(msk).scalar,
    resolver.resolverPublicKey,
  )

  const { tokenService: fromTokenService } = await historicTokenContext(
    params.wallet,
    params.account,
    params.historic,
  )

  const migration = new IntraRollupMigrationService({
    node: params.wallet.node as never,
    fromTokenService,
    toTokenService: params.toTokenService,
    from: params.historic,
    selfResolver,
    recoveryAccount: await predictAccountAddress(
      publicClient,
      requireTupleField(params.current, "accountFactory") as Hex,
      deriveBootstrapKey(msk).address,
    ),
    to: {
      recoveryProtocol: params.current.sipaRecoveryProtocol ?? "legacy-eoa",
      portal: requireTupleField(params.current, "portal") as Hex,
      sipaFactory: requireTupleField(params.current, "sipaFactory") as Hex,
      pool: requireTupleField(params.current, "pool") as Hex,
    },
    publicClient,
  })

  const [resolveSpendMetadata, resolveDepositSpendMetadata] = await Promise.all([
    params.account.makeSpendMetadataResolver(),
    params.account.makeDepositSpendMetadataResolver(),
  ])

  return migration.migrate({
    account: params.account,
    // Shares the receive flow's slot counter — a migration SIPA is one more self-resolution today.
    nonceForDay: (day) => getSipaDepositGateway().nextSelfNonce(params.wallet, day),
    broadcastSipa: (sipa) =>
      getSipaDepositGateway().broadcastResolvedSipa(params.wallet, params.contractService, sipa),
    // Selects the retired FPC whose policy pins the historic token. Built lazily — the subscribe
    // leg is per-FPC.
    sponsor: () =>
      claimSponsorContext(
        { wallet: params.wallet, account: params.account, contractService: params.contractService },
        RAIL_REGISTERED,
        { tuple: params.historic },
      ),
    resolveSpendMetadata,
    resolveDepositSpendMetadata,
    // Default readiness wait: the chain advances on its own (the e2e mines its own blocks).
  })
}
