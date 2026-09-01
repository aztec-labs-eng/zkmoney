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
  fetchSipaResolverOperators,
  IntraRollupMigrationService,
  loadTeeSigner,
  Network,
  resolverSelectionPolicy,
  selectManifestResolverOperator,
  SipaSelfResolver,
  TokenService,
  waitForSandboxL1ToL2Message,
  type ContractService,
  type IntraRollupMigrationResult,
  type ObsidionAccount,
  type ObsidionWallet,
} from "@obsidion/sdk"
import { createPublicClient, fallback, http, type Hex } from "viem"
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
}): Promise<IntraRollupMigrationResult> {
  const config = getConfig()
  const publicClient = l1PublicClient(config)
  const msk = await getAuthService().getSecretKey()
  if (!msk) throw new Error("wallet is locked")

  const records = await fetchSipaResolverOperators(
    publicClient,
    requireTupleField(params.current, "registry") as Hex,
  )
  const resolver = selectManifestResolverOperator(records, {
    pool: requireTupleField(params.current, "pool"),
    depositFeeStore: requireTupleField(params.current, "depositFeeStore"),
    resolverGatewayUrl: params.current.resolverGatewayUrl,
    ...resolverSelectionPolicy(config.network),
  })
  const selfResolver = new SipaSelfResolver(
    deriveStealthKey(msk).scalar,
    resolver.resolverPublicKey,
  )

  // The burn on token A is validated against deployment A's TEE binding, so the live signer
  // (bound to the current portal) cannot co-sign it. Connect to the HISTORIC tuple's own
  // enclave + portal — the same shape createOxideTeeSignerSource uses for the live one,
  // config.enclaveUrl override included. A dead historic enclave fails loudly here.
  const historicTeeSigner = await loadTeeSigner(
    config.enclaveUrl ? `${config.enclaveUrl}/rpc` : params.historic.enclaveUrl,
    params.historic.portal as Hex,
    createPublicClient({
      chain: config.l1Chain,
      transport: fallback([http(config.l1RpcUrl, { timeout: 10_000 })]),
    }) as unknown as Parameters<typeof loadTeeSigner>[2],
  )

  const fromTokenService = await TokenService.create(
    params.wallet,
    params.account,
    AztecAddress.fromStringUnsafe(params.historic.l2Token),
    historicTeeSigner,
  )

  const migration = new IntraRollupMigrationService({
    node: params.wallet.node as never,
    fromTokenService,
    toTokenService: params.toTokenService,
    from: { portal: params.historic.portal as Hex },
    selfResolver,
    to: {
      portal: requireTupleField(params.current, "portal") as Hex,
      sipaFactory: requireTupleField(params.current, "sipaFactory") as Hex,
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
        { targets: [AztecAddress.fromStringUnsafe(params.historic.l2Token)] },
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
