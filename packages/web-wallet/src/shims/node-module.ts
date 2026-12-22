import { WalletError } from "@obsidion/core/errors"

export function createRequire(_from: string | URL): (id: string) => never {
  return (id) => {
    throw new WalletError("invariant", `require("${id}") is not available in the browser`)
  }
}
