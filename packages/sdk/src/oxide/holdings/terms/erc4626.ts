import { adapters } from "@oxide/l1-contracts/multi_step/index.js"
import { BaseError, ContractFunctionRevertedError, erc4626Abi, getAddress, maxUint256 } from "viem"
import type { Address, PublicClient } from "viem"
import { requireAdapter } from "../conversion.js"
import type { BoundTerms, TermsAdapter, TermsClient } from "../terms.js"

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
  const at = { address: vault, abi: erc4626Abi } as const
  // Sky's sUSDS, and the sandbox's stand-in for it, have no `maxDeposit` or `maxRedeem`: no limit.
  const limit = (read: Promise<bigint>) =>
    read.catch((error: unknown) => {
      if (isMissingFunction(error)) return maxUint256
      throw error
    })
  return {
    asset: () => client.readContract({ ...at, functionName: "asset" }),
    maxDeposit: (receiver: Address) =>
      limit(client.readContract({ ...at, functionName: "maxDeposit", args: [receiver] })),
    maxRedeem: (owner: Address) =>
      limit(client.readContract({ ...at, functionName: "maxRedeem", args: [owner] })),
    convertToShares: (assets: bigint) =>
      client.readContract({ ...at, functionName: "convertToShares", args: [assets] }),
    convertToAssets: (shares: bigint) =>
      client.readContract({ ...at, functionName: "convertToAssets", args: [shares] }),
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
