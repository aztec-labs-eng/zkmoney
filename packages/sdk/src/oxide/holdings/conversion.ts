// How a holding's asset is reached from its base's token and back. Each conversion is one module under
// `conversions/`, and the caller's map is the one registry.
import type { MultiStepFeature, ConversionKind, HoldingFeature } from "@obsidion/core/oxide"
import type { Step } from "@oxide/l1-contracts/multi_step/index.js"
import { WalletError } from "@obsidion/core/errors"
import { getAddress } from "viem"
import type { Address, PublicClient } from "viem"
import type { MoveDirection } from "./moveRoute.js"

export type ConversionClient = Pick<PublicClient, "readContract" | "getBlock">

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
   * The steps beside the terms step, before it moving in and after it moving out. They return
   * `minOut` or more.
   */
  steps(direction: MoveDirection, minOut: bigint): Step[]
  quote(direction: MoveDirection, amount: bigint): Promise<ConversionQuote>
}

/** A conversion that returns what it takes. */
export const atPar = async (_direction: MoveDirection, amount: bigint) => ({
  out: amount,
  fee: 0n,
  minOut: amount,
})

export interface ConversionAdapter {
  readonly kind: ConversionKind
  /** Reads the adapters it needs from the executor feature. Throws when the feature lacks one. */
  bind(
    client: ConversionClient,
    feature: MultiStepFeature,
    chainId: bigint,
    holding: HoldingFeature,
  ): Promise<BoundConversion>
}

export type ConversionAdapters = Partial<Record<ConversionKind, ConversionAdapter>>

/** The map a caller resolves holdings' conversions through. */
export const conversionAdapters = (...adapters: ConversionAdapter[]): ConversionAdapters =>
  Object.fromEntries(adapters.map((adapter) => [adapter.kind, adapter]))

/** The adapter a conversion needs, which the executor feature does not list. */
export function requireAdapter(feature: MultiStepFeature, kind: string): Address {
  const address = feature.adapters[kind]
  if (address === undefined) {
    throw new WalletError("holding.unsupported", `the ${feature.id} feature has no ${kind} adapter`)
  }
  return getAddress(address)
}

/** `holding.unsupported` for a holding whose conversion or terms failed to bind with `error`. */
export function unsupported(holding: string, error: unknown): WalletError {
  const reason = error instanceof Error ? error.message : String(error)
  return new WalletError("holding.unsupported", `${holding}: ${reason}`, { cause: error })
}

/** `holding`'s conversion, bound to `feature`'s adapters. */
export async function bindConversion(
  conversions: ConversionAdapters,
  client: ConversionClient,
  args: { chainId: bigint; feature: MultiStepFeature; holding: HoldingFeature },
): Promise<BoundConversion> {
  const { holding } = args
  const adapter = conversions[holding.conversion]
  if (!adapter) {
    throw new WalletError(
      "holding.unsupported",
      `${holding.id}: conversion ${holding.conversion} has no route`,
    )
  }
  return adapter.bind(client, args.feature, args.chainId, holding).catch((error: unknown) => {
    throw unsupported(holding.id, error)
  })
}
