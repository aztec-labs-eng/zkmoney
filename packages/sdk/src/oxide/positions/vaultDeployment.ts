// A vault position's move runs on its deployment's `MultiStepExecutor`: one withdrawal whose user
// payload routes the funds through the shared adapters into the other bridge's portal.
import type { MultiStepFeature, PositionFeature, PositionKind } from "@obsidion/core/oxide"
import type { MultiStepPayload } from "@oxide/l1-contracts/multi_step/index.js"
import { getAddress, isAddressEqual, maxUint256, type Address, type PublicClient } from "viem"
import { erc4626Reader, type Erc4626Reader } from "./erc4626Reader.js"

export interface VaultRouteDeployment {
  chainId: bigint
  /** A `token` position has no vault step: its share is its asset. */
  kind: PositionKind
  executor: Address
  erc4626Adapter: Address
  portalDepositAdapter: Address
  /** Main's portal and its token. */
  main: { portal: Address; token: Address }
  /** The position's portal, which holds the vault's shares. */
  position: { portal: Address }
  /** A vault is its own share token; a token is both. */
  vault: { address: Address; asset: Address }
  /** The position's USD feed for its asset. */
  priceFeed?: Address
}

export class UnsupportedVaultPositionError extends Error {
  constructor(readonly position: string, readonly reason: string) {
    super(`vault position ${position}: ${reason}`)
    this.name = "UnsupportedVaultPositionError"
  }
}

/** The addresses a vault move of `position` routes through. */
export async function readVaultRouteDeployment(
  client: Pick<PublicClient, "readContract">,
  args: { chainId: bigint; executor: MultiStepFeature; position: PositionFeature },
): Promise<VaultRouteDeployment> {
  const { executor, position } = args
  const vault = getAddress(position.position.underlying)
  const asset = position.kind === "vault" ? await erc4626Reader(client, vault).asset() : vault
  return {
    chainId: args.chainId,
    kind: position.kind,
    executor: getAddress(executor.multiStepExecutor),
    erc4626Adapter: getAddress(executor.adapters.erc4626),
    portalDepositAdapter: getAddress(executor.adapters.portalDeposit),
    main: {
      portal: getAddress(position.main.portal),
      token: getAddress(position.main.underlying),
    },
    position: { portal: getAddress(position.position.portal) },
    vault: { address: vault, asset: getAddress(asset) },
    ...(position.priceFeed ? { priceFeed: getAddress(position.priceFeed) } : {}),
  }
}

/** The vault's reads, or a token's: one share is one asset, with no limit. */
export function shareReader(
  client: Pick<PublicClient, "readContract">,
  deployment: VaultRouteDeployment,
): Erc4626Reader {
  if (deployment.kind === "vault") return erc4626Reader(client, deployment.vault.address)
  const same = async (amount: bigint) => amount
  const unlimited = async () => maxUint256
  return {
    asset: async () => deployment.vault.asset,
    maxDeposit: unlimited,
    maxRedeem: unlimited,
    convertToShares: same,
    convertToAssets: same,
  }
}

/**
 * Throws unless the withdrawal pays the manifest's executor and its route funds and calls only the
 * feature's adapters, or the `payee` a send names, so a stale or foreign deployment never receives
 * a move.
 */
export function assertRouteOnFeature(
  withdrawal: { executor: Address; payload: MultiStepPayload },
  feature: MultiStepFeature,
  payee?: Address,
): void {
  if (!isAddressEqual(withdrawal.executor, feature.multiStepExecutor as Address)) {
    throw new Error(
      `The route runs on ${withdrawal.executor}, not the manifest's ${feature.multiStepExecutor}`,
    )
  }
  const adapters = [...(Object.values(feature.adapters) as Address[]), ...(payee ? [payee] : [])]
  const { payload } = withdrawal
  const paid = [
    payload.remainderRecipient,
    ...payload.transfers.map((transfer) => transfer.recipient),
    ...payload.steps.map((step) => step.target),
  ]
  const stranger = paid.find((address) => !adapters.some((a) => isAddressEqual(a, address)))
  if (stranger) throw new Error(`The route pays ${stranger}, which the manifest does not name`)
}
