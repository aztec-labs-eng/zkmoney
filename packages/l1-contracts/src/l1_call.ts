import {
  BaseError,
  ContractFunctionRevertedError,
  ExecutionRevertedError,
  RawContractError,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"

/** An L1 call: the contract, and the calldata with its selector. */
export interface L1Call {
  to: Address
  data: Hex
}

/** Whether `call` runs on L1 now: false when it reverts, a throw when the read itself fails. */
export async function callSimulates(
  client: Pick<PublicClient, "call">,
  call: L1Call & { account?: Address },
): Promise<boolean> {
  try {
    await client.call(call)
    return true
  } catch (err) {
    if (
      err instanceof BaseError &&
      err.walk(
        (e) =>
          e instanceof ContractFunctionRevertedError ||
          e instanceof ExecutionRevertedError ||
          e instanceof RawContractError,
      )
    ) {
      return false
    }
    // A revert without decodable data still surfaces as an execution error carrying "reverted".
    if (err instanceof BaseError && /revert/i.test(err.shortMessage)) return false
    throw err
  }
}
