// A vault position's move runs on its deployment's `MultiStepExecutor`: one withdrawal whose user
// payload routes the funds through the shared adapters into the other bridge's portal.
import type { MultiStepFeature, PositionConversion, PositionFeature } from "@obsidion/core/oxide"
import { SkyConverterAdapterAbi } from "@oxide/l1-contracts/artifacts.js"
import type { MultiStepPayload } from "@oxide/l1-contracts/multi_step/index.js"
import { erc4626Abi, getAddress, isAddressEqual, type Address, type PublicClient } from "viem"

/** The conversions a vault move routes: the vault takes DAI, or USDS through Sky's converter. */
export type VaultConversion = Extract<PositionConversion, "None" | "DaiUsds">

export interface VaultRouteDeployment {
  chainId: bigint
  executor: Address
  erc4626Adapter: Address
  portalDepositAdapter: Address
  /** Set for `DaiUsds`, with the tokens its converter swaps. */
  skyConverter?: { address: Address; dai: Address; usds: Address }
  conversion: VaultConversion
  /** Main's portal and its DAI. */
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

const isVaultConversion = (conversion: PositionConversion): conversion is VaultConversion =>
  conversion === "None" || conversion === "DaiUsds"

/**
 * The addresses a vault move of `position` routes through. Reads the vault's asset and, for
 * `DaiUsds`, the tokens of the Sky converter adapter, which must convert Main's DAI.
 */
export async function readVaultRouteDeployment(
  client: Pick<PublicClient, "readContract">,
  args: { chainId: bigint; executor: MultiStepFeature; position: PositionFeature },
): Promise<VaultRouteDeployment> {
  const { executor, position } = args
  if (position.kind !== "vault") {
    throw new UnsupportedVaultPositionError(position.id, `kind ${position.kind} is not a vault`)
  }
  const { conversion } = position
  if (!isVaultConversion(conversion)) {
    throw new UnsupportedVaultPositionError(position.id, `conversion ${conversion} has no route`)
  }
  const vault = getAddress(position.position.underlying)
  const dai = getAddress(position.main.underlying)
  const converter = getAddress(executor.skyConverterAdapter)
  const [asset, skyConverter] = await Promise.all([
    client.readContract({ address: vault, abi: erc4626Abi, functionName: "asset" }),
    conversion === "DaiUsds" ? readSkyConverter(client, converter) : undefined,
  ])
  if (skyConverter && !isAddressEqual(skyConverter.dai, dai)) {
    throw new UnsupportedVaultPositionError(
      position.id,
      `the Sky converter takes ${skyConverter.dai}, not Main's ${dai}`,
    )
  }
  return {
    chainId: args.chainId,
    executor: getAddress(executor.multiStepExecutor),
    erc4626Adapter: getAddress(executor.erc4626Adapter),
    portalDepositAdapter: getAddress(executor.portalDepositAdapter),
    ...(skyConverter ? { skyConverter: { address: converter, ...skyConverter } } : {}),
    conversion,
    main: { portal: getAddress(position.main.portal), token: dai },
    position: { portal: getAddress(position.position.portal) },
    vault: { address: vault, asset: getAddress(asset) },
  }
}

async function readSkyConverter(client: Pick<PublicClient, "readContract">, adapter: Address) {
  const [dai, usds] = await Promise.all([
    client.readContract({ address: adapter, abi: SkyConverterAdapterAbi, functionName: "DAI" }),
    client.readContract({ address: adapter, abi: SkyConverterAdapterAbi, functionName: "USDS" }),
  ])
  return { dai: getAddress(dai), usds: getAddress(usds) }
}

/**
 * Throws unless the withdrawal pays the manifest's executor and its route funds and calls only the
 * manifest's adapters, so a stale or foreign deployment never receives a move.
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
  const adapters = [
    feature.erc4626Adapter,
    feature.portalDepositAdapter,
    feature.skyConverterAdapter,
  ] as Address[]
  const { payload } = withdrawal
  const paid = [
    payload.remainderRecipient,
    ...payload.transfers.map((transfer) => transfer.recipient),
    ...payload.steps.map((step) => step.target),
  ]
  const stranger = paid.find((address) => !adapters.some((a) => isAddressEqual(a, address)))
  if (stranger) throw new Error(`The route pays ${stranger}, which the manifest does not name`)
}
