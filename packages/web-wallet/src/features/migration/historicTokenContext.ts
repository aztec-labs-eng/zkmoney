/**
 * Operating on a retired deployment's l2Token. The live TEE signer is bound to the current portal,
 * so nothing on a historic token — a migration burn, a paylink refund — can be co-signed by it:
 * connect to that tuple's own enclave + portal, pin the token service to its address, and select
 * the retired FPC whose policy pins that token.
 */
import { AztecAddress } from "@aztec/aztec.js/addresses"
import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  IntraRollupMigrationService,
  loadTeeSigner,
  registerVendoredInstance,
  resolveOxideTupleVersions,
  TokenService,
  type ObsidionAccount,
  type ObsidionWallet,
  type TeeSigner,
} from "@obsidion/sdk"
import { createPublicClient, fallback, http, type Hex } from "viem"
import { getConfig } from "../../config/env"

/** The retired deployment whose l2Token is `tokenAddress`, or null when none in the manifest has it. */
export async function findHistoricTuple(tokenAddress: string): Promise<OxideEnvTuple | null> {
  const config = getConfig()
  const { historic } = await IntraRollupMigrationService.detectHistoricDeployments({
    ...config.oxideProfile,
    network: config.network,
  })
  return historic.find((t) => t.l2Token.toLowerCase() === tokenAddress.toLowerCase()) ?? null
}

/** Raised for a retired deployment this build has no artifact or adapter for. */
export class UnsupportedDeploymentError extends Error {
  constructor(public readonly portal: string, public readonly reason: string) {
    super(`update the app to migrate from deployment ${portal} (${reason})`)
    this.name = "UnsupportedDeploymentError"
  }
}

/** Token service + TEE signer for a retired tuple, `config.enclaveUrl` override included. A dead
 *  historic enclave fails loudly here. The token is bound PXE-first to the class the tuple
 *  declares, so the burn is encoded against the retired artifact. */
export async function historicTokenContext(
  wallet: ObsidionWallet,
  account: ObsidionAccount,
  historic: OxideEnvTuple,
): Promise<{ tokenService: TokenService; teeSigner: TeeSigner }> {
  const config = getConfig()
  const { token } = await resolveOxideTupleVersions(historic)
  if (!token.supported) throw new UnsupportedDeploymentError(historic.portal, token.reason)
  const bound = await registerVendoredInstance(
    { pxe: wallet.pxe as never, node: wallet.node as never },
    AztecAddress.fromStringUnsafe(historic.l2Token),
    token,
  )
  if (!bound.ok) {
    throw bound.reason === "class-mismatch"
      ? new UnsupportedDeploymentError(
          historic.portal,
          `class-mismatch: chain runs ${bound.onChainClassId}`,
        )
      : new Error(`no token instance at ${historic.l2Token}`)
  }
  const teeSigner = await loadTeeSigner(
    config.enclaveUrl ? `${config.enclaveUrl}/rpc` : historic.enclaveUrl,
    historic.portal as Hex,
    createPublicClient({
      chain: config.l1Chain,
      transport: fallback([http(config.l1RpcUrl, { timeout: 10_000 })]),
    }) as unknown as Parameters<typeof loadTeeSigner>[2],
  )
  const tokenService = await TokenService.create(
    wallet,
    account,
    AztecAddress.fromStringUnsafe(historic.l2Token),
    teeSigner,
  )
  return { tokenService, teeSigner }
}

/** BY_ADDRESS targets that make `claimSponsorContext` select the retired FPC pinning this token. */
export function historicSponsorTargets(historic: OxideEnvTuple): AztecAddress[] {
  return [AztecAddress.fromStringUnsafe(historic.l2Token)]
}
