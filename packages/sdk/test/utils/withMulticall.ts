/** A fake client's `multicall`: each call goes through its `readContract`, and Multicall3's block timestamp is its latest block's. */
type ReadingClient = {
  readContract: (read: never) => Promise<unknown>
  getBlock: (params?: never) => Promise<{ timestamp?: bigint }>
}

interface MulticallRequest {
  contracts: readonly { functionName: string }[]
  allowFailure?: boolean
}

export function withMulticall<T extends ReadingClient>(
  client: T,
): T & { multicall: (request: MulticallRequest) => Promise<unknown[]> } {
  const read = async (call: { functionName: string }) =>
    call.functionName === "getCurrentBlockTimestamp"
      ? (await client.getBlock()).timestamp
      : client.readContract(call as never)
  const multicall = ({ contracts, allowFailure = true }: MulticallRequest) =>
    Promise.all(
      contracts.map(async (call) => {
        if (!allowFailure) return read(call)
        try {
          return { status: "success", result: await read(call) }
        } catch (error) {
          return { status: "failure", error }
        }
      }),
    )
  return Object.assign(client, { multicall })
}
