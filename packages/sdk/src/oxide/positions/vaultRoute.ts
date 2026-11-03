import type { Fr } from "@aztec-labs/aztec.js/fields"
import { EthAddress } from "@aztec-labs/foundation/eth-address"
import {
  adapters,
  encodeMultiStepPayload,
  withdrawalRoute,
  type CompiledRoute,
  type MultiStepPayload,
} from "@oxide/l1-contracts/multi_step/index.js"
import { deriveRecoveryCommitment } from "@oxide/oxide-lib/sipa_recovery.js"
import type { Address, Hex } from "viem"
import type { VaultRouteDeployment } from "./vaultDeployment.js"

/** `in`: DAI from Main into the vault's position. `out`: the position's shares back to Main. */
export type VaultMoveDirection = "in" | "out"

export interface VaultMoveRouteArgs {
  direction: VaultMoveDirection
  /** The least the vault step may return: shares moving in, its asset moving out. */
  minOut: bigint
  /** Opens to the account that claims the deposit at the destination portal. */
  recipientCommitment: Hex
}

/** The bridge a move withdraws from, and the token it withdraws. */
export function vaultMoveSource(
  deployment: VaultRouteDeployment,
  direction: VaultMoveDirection,
): { portal: Address; token: Address } {
  return direction === "in"
    ? deployment.main
    : { portal: deployment.position.portal, token: deployment.vault.address }
}

/**
 * The route of a move: everything the executor keeps after the relayer tip, in one lane, converted
 * and run through the vault into the destination portal. Throws as oxide's builders do, on a step
 * that takes the wrong token or an unbounded vault step.
 */
export function vaultMoveRoute(
  deployment: VaultRouteDeployment,
  args: VaultMoveRouteArgs,
): CompiledRoute {
  const { erc4626, portalDeposit, skyConverter } = adapters({
    chainId: deployment.chainId,
    configs: {
      erc4626: { address: deployment.erc4626Adapter },
      portalDeposit: { address: deployment.portalDepositAdapter },
      skyConverter: deployment.skyConverter,
    },
  })
  const vault = { asset: deployment.vault.asset, share: deployment.vault.address }
  const { minOut, recipientCommitment } = args
  if (args.direction === "in") {
    const portal = { address: deployment.position.portal, asset: vault.share }
    return withdrawalRoute({ token: deployment.main.token }).remainder((lane) =>
      (skyConverter ? lane.step(skyConverter.daiToUsds()) : lane)
        .step(erc4626.deposit({ vault, minOut }))
        .end(portalDeposit.deposit({ portal, recipientCommitment })),
    )
  }
  const portal = { address: deployment.main.portal, asset: deployment.main.token }
  return withdrawalRoute({ token: vault.share }).remainder((lane) => {
    const redeemed = lane.step(erc4626.redeem({ vault, minOut }))
    return (skyConverter ? redeemed.step(skyConverter.usdsToDai()) : redeemed).end(
      portalDeposit.deposit({ portal, recipientCommitment }),
    )
  })
}

/** Who may take a move back with `MultiStepExecutor.recover` while its route reverts. */
export interface VaultMoveRecovery {
  salt: Fr
  account: Address
}

export interface VaultMove {
  /** What the withdrawal pays: the deployment's `MultiStepExecutor`. */
  executor: Address
  payload: MultiStepPayload
  /** `payload`, encoded: what the withdrawal commits to. */
  userPayload: Buffer
}

/** The withdrawal of a move: its route, the relayer tip in the withdrawn token, and its recovery. */
export function buildVaultMove(
  deployment: VaultRouteDeployment,
  args: VaultMoveRouteArgs & { relayerTip: bigint; recovery: VaultMoveRecovery },
): VaultMove {
  const recoveryCommitment = deriveRecoveryCommitment(
    args.recovery.salt,
    EthAddress.fromString(args.recovery.account),
  ).toString() as Hex
  const payload = {
    relayerTip: args.relayerTip,
    recoveryCommitment,
    ...vaultMoveRoute(deployment, args),
  }
  return {
    executor: deployment.executor,
    payload,
    userPayload: encodeMultiStepPayload(payload),
  }
}
