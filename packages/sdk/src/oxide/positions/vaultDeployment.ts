// A vault position's move runs on its deployment's `MultiStepExecutor`: one withdrawal whose user
// payload routes the funds through the shared adapters into the other bridge's portal.
import type { MultiStepFeature, PositionFeature } from "@obsidion/core/oxide"
import type { MultiStepPayload } from "@oxide/l1-contracts/multi_step/index.js"
import { getAddress, isAddressEqual, type Address, type PublicClient } from "viem"
import { erc4626Reader } from "./erc4626Reader.js"

export interface VaultRouteDeployment {
  chainId: bigint
  executor: Address
  erc4626Adapter: Address
  portalDepositAdapter: Address
  /** Main's portal and its token. */
  main: { portal: Address; token: Address }
  /** The position's portal, which holds the vault's shares. */
  position: { portal: Address }
  /** A vault is its own share token. */
  vault: { address: Address; asset: Address }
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
  if (position.kind !== "vault") {
    throw new UnsupportedVaultPositionError(position.id, `kind ${position.kind} is not a vault`)
  }
  const vault = getAddress(position.position.underlying)
  return {
    chainId: args.chainId,
    executor: getAddress(executor.multiStepExecutor),
    erc4626Adapter: getAddress(executor.adapters.erc4626),
    portalDepositAdapter: getAddress(executor.adapters.portalDeposit),
    main: {
      portal: getAddress(position.main.portal),
      token: getAddress(position.main.underlying),
    },
    position: { portal: getAddress(position.position.portal) },
    vault: { address: vault, asset: getAddress(await erc4626Reader(client, vault).asset()) },
  }
}

/**
 * Throws unless the withdrawal pays the manifest's executor and its route funds and calls only the
 * feature's adapters, so a stale or foreign deployment never receives a move.
 */
export function assertRouteOnFeature(
  withdrawal: { executor: Address; payload: MultiStepPayload },
  feature: MultiStepFeature,
): void {
  if (!isAddressEqual(withdrawal.executor, feature.multiStepExecutor as Address)) {
    throw new Error(
      `The route runs on ${withdrawal.executor}, not the manifest's ${feature.multiStepExecutor}`,
    )
  }
  const adapters = Object.values(feature.adapters) as Address[]
  const { payload } = withdrawal
  const paid = [
    payload.remainderRecipient,
    ...payload.transfers.map((transfer) => transfer.recipient),
    ...payload.steps.map((step) => step.target),
  ]
  const stranger = paid.find((address) => !adapters.some((a) => isAddressEqual(a, address)))
  if (stranger) throw new Error(`The route pays ${stranger}, which the manifest does not name`)
}
