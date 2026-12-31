/**
 * Stands in for `node:module`. `@aztec-labs/ethereum`'s L1 deploy module calls `createRequire` when
 * it is imported, and no wallet flow deploys L1 contracts.
 */
import { WalletError } from "@obsidion/core/errors"

export function createRequire(_from: string | URL): (id: string) => never {
  return (id) => {
    throw new WalletError("invariant", `require("${id}") does not run in a web view`)
  }
}
