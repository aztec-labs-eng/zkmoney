import { adapters } from "@oxide/l1-contracts/multi_step/index.js"
import {
  BaseError,
  ContractFunctionRevertedError,
  erc4626Abi,
  getAddress,
  maxUint256,
  type Address,
  type ContractFunctionArgs,
  type ContractFunctionName,
  type PublicClient,
} from "viem"
import { requireAdapter } from "../conversion.js"
import type { BoundTerms, TermsAdapter, TermsClient } from "../terms.js"

type Erc4626ReadFn = ContractFunctionName<typeof erc4626Abi, "view">
type Erc4626Args<F extends Erc4626ReadFn> = ContractFunctionArgs<typeof erc4626Abi, "view", F>

/** A revert with no data: what a contract without the function gives. */
function isMissingFunction(error: unknown): boolean {
  const reverted =
    error instanceof BaseError &&
    error.walk((cause) => cause instanceof ContractFunctionRevertedError)
  return (
    reverted instanceof ContractFunctionRevertedError &&
    (reverted.raw === undefined || reverted.raw === "0x")
  )
}

/** The reads a move needs from an ERC-4626 vault; the one place holdings code names its ABI. */
export function erc4626Reader(client: Pick<PublicClient, "readContract">, vault: Address) {
  const read = <F extends Erc4626ReadFn>(functionName: F, args: Erc4626Args<F>) =>
    client.readContract({
      address: vault,
      abi: erc4626Abi,
      functionName,
      args,
    } as never) as Promise<F extends "asset" ? Address : bigint>
  // Sky's sUSDS, and the sandbox's stand-in for it, have no `maxDeposit` or `maxRedeem`: no limit.
  const limit = (functionName: "maxDeposit" | "maxRedeem", holder: Address) =>
    read(functionName, [holder]).catch((error: unknown) => {
      if (isMissingFunction(error)) return maxUint256
      throw error
    })
  return {
    asset: () => read("asset", []),
    maxDeposit: (receiver: Address) => limit("maxDeposit", receiver),
    maxRedeem: (owner: Address) => limit("maxRedeem", owner),
    convertToShares: (assets: bigint) => read("convertToShares", [assets]),
    convertToAssets: (shares: bigint) => read("convertToAssets", [shares]),
  }
}


/** The terms of a vault of `asset` whose shares are `share`, stepped through `adapter`. */
export function erc4626BoundTerms(
  client: TermsClient,
  chainId: bigint,
  adapter: Address,
  vault: { share: Address; asset: Address },
): BoundTerms {
  const { erc4626 } = adapters({ chainId, configs: { erc4626: { address: adapter } } })
  const steps = {
    in: (minOut: bigint) => [erc4626.deposit({ vault, minOut })],
    out: (minOut: bigint) => [erc4626.redeem({ vault, minOut })],
  }
  return {
    asset: vault.asset,
    reader: erc4626Reader(client, vault.share),
    steps: (direction, minOut) => steps[direction](minOut),
    tipPrice: { kind: "vaultShare", vault: vault.share },
  }
}

/** An ERC-4626 vault's shares: the vault step deposits its asset and redeems the shares. */
export const erc4626Terms: TermsAdapter = {
  kind: "erc4626",
  async bind(client, feature, chainId, holding) {
    const share = getAddress(holding.held.underlying)
    const asset = getAddress(await erc4626Reader(client, share).asset())
    return erc4626BoundTerms(client, chainId, requireAdapter(feature, "erc4626"), { share, asset })
  },
}
