import { WalletError } from "@obsidion/core/errors"

/** The tips a quote refused for exceeding the burn, in the burn's units. */
export const tipsOf = (err: unknown): bigint | undefined =>
  err instanceof WalletError && err.code === "move.tipsExceedAmount" && err.data?.tips
    ? BigInt(err.data.tips)
    : undefined
