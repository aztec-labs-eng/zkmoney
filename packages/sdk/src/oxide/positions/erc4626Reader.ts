import {
  BaseError,
  ContractFunctionRevertedError,
  erc4626Abi,
  maxUint256,
  type Address,
  type ContractFunctionArgs,
  type ContractFunctionName,
  type PublicClient,
} from "viem"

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

/** The reads a move needs from an ERC-4626 vault; the one place positions code names its ABI. */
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

export type Erc4626Reader = ReturnType<typeof erc4626Reader>
