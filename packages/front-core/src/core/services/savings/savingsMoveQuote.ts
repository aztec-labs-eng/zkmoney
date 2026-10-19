import type { OxideEnvTuple } from "@obsidion/core/types"
import {
  quoteSkyEscrowTip,
  quoteSkyReleaseTip,
  readPlainWithdrawalFee,
  SkyTipExceedsFundingError,
} from "@obsidion/sdk"
import { EthAddress } from "@aztec-labs/aztec.js/addresses"
import { SkyEscrowFactoryAbi, SkyRoute } from "@oxide/experiments/sky/sky_savings.js"
import { erc4626Abi, type Address, type PublicClient } from "viem"
import type { SavingsDirection, SavingsQuote } from "./types"

/** Main is the DAI deployment; Savings the sUSDS one. Both sit in the one oxide manifest. */
export interface SavingsDeployments {
  main: OxideEnvTuple
  savings: OxideEnvTuple
}

export interface SkyFactory {
  address: Address
  dai: Address
  sUsds: Address
}

/** The amount cannot pay the move's fees; `fee` is what they come to, in DAI. */
export class SavingsFeeError extends Error {
  constructor(readonly fee: bigint) {
    super("The amount does not cover the move's fees")
  }
}

export const tupleField = (tuple: OxideEnvTuple, field: keyof OxideEnvTuple): Address => {
  const value = tuple[field]
  if (typeof value !== "string" || !value) throw new Error(`oxide manifest lacks ${field}`)
  return value as Address
}

export const savingsRoute = (direction: SavingsDirection): SkyRoute =>
  direction === "in" ? SkyRoute.Stake : SkyRoute.Unstake

const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The two portals a Sky escrow factory's escrows deposit into: DAI's for a move out, sUSDS's for a move in. */
export async function readSkyFactoryPortals(
  client: Pick<PublicClient, "readContract">,
  factory: Address,
): Promise<{ daiPortal: Address; sUsdsPortal: Address }> {
  const read = (functionName: "DAI_PORTAL" | "SUSDS_PORTAL") =>
    client.readContract({
      address: factory,
      abi: SkyEscrowFactoryAbi,
      functionName,
    }) as Promise<Address>
  const [daiPortal, sUsdsPortal] = await Promise.all([read("DAI_PORTAL"), read("SUSDS_PORTAL")])
  return { daiPortal, sUsdsPortal }
}

/** The Sky escrow factory the manifest names, checked to move between these two deployments. */
export async function resolveSkyFactory(
  client: Pick<PublicClient, "readContract">,
  { main, savings }: SavingsDeployments,
): Promise<SkyFactory> {
  const address = (main.skyEscrowFactory || savings.skyEscrowFactory) as Address | undefined
  if (!address) throw new Error("The oxide manifest names no Sky escrow factory")
  const read = (functionName: "DAI" | "SUSDS") =>
    client.readContract({ address, abi: SkyEscrowFactoryAbi, functionName }) as Promise<Address>
  const [dai, sUsds, { daiPortal, sUsdsPortal }] = await Promise.all([
    read("DAI"),
    read("SUSDS"),
    readSkyFactoryPortals(client, address),
  ])
  if (!sameAddress(daiPortal, main.portal) || !sameAddress(sUsdsPortal, savings.portal)) {
    throw new Error(
      `The Sky escrow factory ${address} moves between ${daiPortal} and ${sUsdsPortal}, not this wallet's deployments`,
    )
  }
  return { address, dai, sUsds }
}

export interface SavingsQuoteDeps {
  client: PublicClient
  deployments: SavingsDeployments
  factory: SkyFactory
}

/**
 * What the source's withdrawal executor takes from the burn. A move in releases through main's plain
 * executor; a move out through the Sky withdrawal executor, which charges no fee.
 */
export function readSavingsWithdrawalFee(
  client: Pick<PublicClient, "readContract">,
  deployments: SavingsDeployments,
  direction: SavingsDirection,
): Promise<bigint> {
  if (direction === "out") return Promise.resolve(0n)
  return readPlainWithdrawalFee(
    client,
    EthAddress.fromString(tupleField(deployments.main, "plainWithdrawalExecutor")),
  )
}

/** The burn's value, the executor's fee and the tip its release offers. */
async function releaseLeg(
  deps: SavingsQuoteDeps,
  direction: SavingsDirection,
  amount: bigint,
  paid: { releaseTip?: bigint } = {},
) {
  const { client, factory } = deps
  const { main, savings } = deps.deployments
  const source = direction === "in" ? main : savings
  const route = savingsRoute(direction)
  const toDai = (shares: bigint) =>
    client.readContract({
      address: factory.sUsds,
      abi: erc4626Abi,
      functionName: "convertToAssets",
      args: [shares],
    })
  const [releaseTip, value, withdrawalFee] = await Promise.all([
    paid.releaseTip ??
      quoteSkyReleaseTip(client, tupleField(source, "withdrawalSubsidy"), route).then(
        (release) => release.relayerTip,
      ),
    direction === "in" ? amount : toDai(amount),
    readSavingsWithdrawalFee(client, deps.deployments, direction),
  ])
  return { source, route, releaseTip, value, withdrawalFee }
}

/**
 * Prices a move the way the escrow settles it: the executor's fee and the release tip come off the
 * burn and the escrow's run pays its tip.
 */
export async function quoteSavingsMove(
  deps: SavingsQuoteDeps,
  direction: SavingsDirection,
  amount: bigint,
): Promise<SavingsQuote> {
  const { client, factory } = deps
  const { main } = deps.deployments
  const { source, route, releaseTip, value, withdrawalFee } = await releaseLeg(
    deps,
    direction,
    amount,
  )
  const released = withdrawalFee + releaseTip
  const escrowFunding = value - released
  if (escrowFunding <= 0n) throw new SavingsFeeError(released)
  const tip = await quoteSkyEscrowTip(
    client,
    {
      skyEscrowFactory: factory.address,
      operationExecutor: tupleField(main, "operationExecutor"),
      dai: factory.dai,
      withdrawalSubsidy: tupleField(source, "withdrawalSubsidy"),
    },
    { route, escrowFunding, sender: factory.address },
  ).catch((err: unknown) => {
    if (err instanceof SkyTipExceedsFundingError)
      throw new SavingsFeeError(released + err.tip.relayerTip)
    throw err
  })
  const net = escrowFunding - tip.relayerTip
  if (net <= 0n) throw new SavingsFeeError(released + tip.relayerTip)
  return {
    direction,
    amount,
    value,
    withdrawalFee,
    releaseTip,
    escrowTip: tip.relayerTip,
    escrowFunding,
    net,
    fee: value - net,
  }
}

/**
 * What a burned move should land, priced the way its quote would have been, for a move rebuilt from
 * its burn without one. The escrow's tip is the burn's; the release tip is the burn's where it kept
 * it, else priced now.
 */
export async function expectedSavingsNet(
  deps: SavingsQuoteDeps,
  direction: SavingsDirection,
  amount: bigint,
  paid: { escrowTip: bigint; releaseTip?: bigint },
): Promise<bigint> {
  const { releaseTip, value, withdrawalFee } = await releaseLeg(deps, direction, amount, paid)
  const net = value - withdrawalFee - releaseTip - paid.escrowTip
  return net > 0n ? net : 0n
}
