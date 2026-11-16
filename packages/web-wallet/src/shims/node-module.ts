/**
 * Browser stub for `node:module`. `@aztec-labs/ethereum`'s `deploy_aztec_l1_contracts.js` calls
 * `createRequire` at import. `@aztec-labs/ethereum/deploy-l1-contract` imports that module for
 * `DEPLOYER_ADDRESS`, the `@oxide/l1-contracts` deploy helpers import `deploy-l1-contract`, and the
 * `@oxide/l1-contracts` barrel re-exports them. The wallet, the sdk, front-core and
 * `@oxide/oxide-client` import the barrel. No wallet flow deploys L1 contracts; the returned
 * `require` fails loudly if one ever runs.
 *
 * Goes, with its alias and the `path` polyfill, when `deploy-l1-contract` stops importing
 * `deploy_aztec_l1_contracts.js` or the `@oxide/l1-contracts` barrel stops re-exporting
 * `./deploy/index.js`.
 */
import { WalletError } from "@obsidion/core/errors"

export function createRequire(_from: string | URL): (id: string) => never {
  return (id) => {
    throw new WalletError("invariant", `require("${id}") is not available in the browser`)
  }
}
