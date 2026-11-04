// How a vault's asset is reached from Main's token and back. Each conversion is one module under
// `conversions/`, and the caller's map is the one registry.
import type { MultiStepFeature, PositionConversion, PositionFeature } from "@obsidion/core/oxide"
import type { Step } from "@oxide/l1-contracts/multi_step/index.js"
import { getAddress, type Address, type PublicClient } from "viem"
import { UnsupportedVaultPositionError } from "./vaultDeployment.js"
import type { VaultMoveDirection } from "./vaultRoute.js"

export type ConversionClient = Pick<PublicClient, "readContract">

/** What a conversion of an amount returns now, and the least its steps are built to accept. */
export interface ConversionQuote {
  out: bigint
  /** What the conversion takes, in the token it converts. */
  fee: bigint
  minOut: bigint
}

/** A conversion on one deployment's adapters. */
export interface BoundConversion {
  /**
   * The steps beside the vault step, before it moving in and after it moving out. They return
   * `minOut` or more.
   */
  steps(direction: VaultMoveDirection, minOut: bigint): Step[]
  quote(direction: VaultMoveDirection, amount: bigint): Promise<ConversionQuote>
}

/** A conversion that returns what it takes. */
export const atPar = async (_direction: VaultMoveDirection, amount: bigint) => ({
  out: amount,
  fee: 0n,
  minOut: amount,
})

export interface ConversionAdapter {
  readonly kind: PositionConversion
  /**
   * Reads the adapters it needs from the executor feature, and anything else from `position`.
   * Throws when either lacks what it needs.
   */
  bind(
    client: ConversionClient,
    feature: MultiStepFeature,
    chainId: bigint,
    position: PositionFeature,
  ): Promise<BoundConversion>
}

export type VaultConversions = Partial<Record<PositionConversion, ConversionAdapter>>

/** The map a caller resolves positions' conversions through. */
export const vaultConversions = (...adapters: ConversionAdapter[]): VaultConversions =>
  Object.fromEntries(adapters.map((adapter) => [adapter.kind, adapter]))

/** The adapter a conversion needs, which the executor feature does not list. */
export function requireAdapter(feature: MultiStepFeature, kind: string): Address {
  const address = feature.adapters[kind]
  if (address === undefined) throw new Error(`the ${feature.id} feature has no ${kind} adapter`)
  return getAddress(address)
}

/** `position`'s conversion, bound to `feature`'s adapters. */
export async function bindVaultConversion(
  conversions: VaultConversions,
  client: ConversionClient,
  args: { chainId: bigint; feature: MultiStepFeature; position: PositionFeature },
): Promise<BoundConversion> {
  const { position } = args
  const adapter = conversions[position.conversion]
  if (!adapter) {
    throw new UnsupportedVaultPositionError(
      position.id,
      `conversion ${position.conversion} has no route`,
    )
  }
  return adapter.bind(client, args.feature, args.chainId, position).catch((error: unknown) => {
    throw new UnsupportedVaultPositionError(
      position.id,
      error instanceof Error ? error.message : String(error),
    )
  })
}
