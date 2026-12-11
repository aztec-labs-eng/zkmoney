/**
 * The escrow reader's `deployAndExecute` simulation decides whether a funded escrow is fillable or
 * parked for recovery, so what it sends matters: it pays its caller the tip, and a zero-address caller
 * makes every simulation revert on the ERC20 transfer.
 */
import { describe, expect, it, vi } from "vitest"
import {
  type Abi,
  type AbiEvent,
  BaseError,
  CallExecutionError,
  ContractFunctionRevertedError,
  ExecutionRevertedError,
  HttpRequestError,
  RawContractError,
  encodeAbiParameters,
  getAbiItem,
  getAddress,
  pad,
  toEventSelector,
  type Hex,
} from "viem"
import {
  LegacySwapEscrowEventsAbi,
  SwapEscrowAbi,
  SwapEscrowFactoryAbi,
} from "@obsidion/l1-contracts/swap_on_withdraw.js"
import { L1SwapEscrowReader } from "../../../src/oxide/escrow/swapEscrowReader.js"
import { encodeSwapEscrowExecute } from "../../../src/oxide/escrow/swapOnWithdraw.js"

const FACTORY = "0x00000000000000000000000000000000000fac70"
const DAI = "0x6b175474e89094c44da98b954eedeac495271d0f"
const ESCROW = "0x000000000000000000000000000000000000e5e5"
const LEGACY_ARGS = {
  route: 0,
  recipient: "0x0000000000000000000000000000000000000b0b",
  recoveryCommitment: `0x${"5a".repeat(32)}`,
  relayerTip: 5n * 10n ** 18n,
  nonce: `0x${"11".repeat(32)}`,
} as const
const ARGS = { ...LEGACY_ARGS, daiForGas: 0n, minEthForGas: 0n }
const V2 = { layout: "v2", args: ARGS } as const

const client = (
  call: (request: { to: string; data: string; account?: string }) => Promise<unknown>,
  getContractEvents?: (query: {
    address: string
    eventName: string
    args?: { escrow?: string }
    toBlock?: bigint
  }) => Promise<unknown>,
) =>
  ({
    call: vi.fn(call),
    // DAI's balance of the escrow; nothing else holds any.
    readContract: vi.fn(async ({ address, args }: { address: string; args: readonly string[] }) =>
      address === DAI && args[0] === ESCROW ? 7n : 0n,
    ),
    getCode: vi.fn(async () => "0x363d"),
    getBlockNumber: vi.fn(async () => 100n),
    getContractEvents: vi.fn(getContractEvents ?? (async () => [])),
  } as never)

describe("L1SwapEscrowReader.deploySimulates", () => {
  const RUN = encodeSwapEscrowExecute(V2)

  it("simulates the factory's run of the calldata as the given payee", async () => {
    // The run succeeds only when the payee sends it to the factory, since it pays its sender the tip.
    const node = async ({ to, data, account }: { to: string; data: string; account?: string }) => {
      if (to !== FACTORY || data !== RUN || account !== ARGS.recipient) {
        throw new CallExecutionError(new ExecutionRevertedError(), {})
      }
      return {}
    }
    const reader = new L1SwapEscrowReader(client(node), { dai: DAI })
    await expect(reader.deploySimulates(FACTORY, RUN, ARGS.recipient)).resolves.toBe(true)
  })

  it.each([
    [
      "a decoded revert",
      new BaseError("execution reverted", {
        cause: new ContractFunctionRevertedError({ abi: [], functionName: "deployAndExecute" }),
      }),
    ],
    ["a node's revert", new CallExecutionError(new ExecutionRevertedError(), {})],
    ["revert data", new CallExecutionError(new RawContractError({ data: "0x1234" }), {})],
  ])("reads %s as unfillable", async (_, revert) => {
    const reader = new L1SwapEscrowReader(
      client(async () => {
        throw revert
      }),
      { dai: DAI },
    )
    await expect(reader.deploySimulates(FACTORY, RUN, ARGS.recipient)).resolves.toBe(false)
  })

  it("lets an RPC failure through, so the caller retries instead of parking the record", async () => {
    const reader = new L1SwapEscrowReader(
      client(async () => {
        throw new HttpRequestError({ url: "http://rpc", details: "socket hang up" })
      }),
      { dai: DAI },
    )
    await expect(reader.deploySimulates(FACTORY, RUN, ARGS.recipient)).rejects.toThrow(
      /socket hang up/,
    )
  })
})

/** Logs a factory or escrow emitted, answered the way `getContractEvents` filters them. */
interface ChainLog {
  address: string
  eventName: string
  escrow?: string
  token?: string
  transactionHash: string
  blockNumber?: bigint
  logIndex?: number
}

const chain =
  (logs: ChainLog[]) =>
  async (query: {
    address: string
    eventName: string
    args?: { escrow?: string; token?: string }
    fromBlock?: bigint
    toBlock?: bigint
  }) =>
    logs
      .filter(
        ({ address, eventName, escrow, token, blockNumber = 100n }) =>
          address === query.address &&
          eventName === query.eventName &&
          (query.args?.escrow === undefined || escrow === query.args.escrow) &&
          (query.args?.token === undefined || token === query.args.token) &&
          (query.fromBlock === undefined || blockNumber >= query.fromBlock) &&
          (query.toBlock === undefined || blockNumber <= query.toBlock),
      )
      .map(({ transactionHash, blockNumber = 100n, logIndex = 0, token = DAI }) => ({
        transactionHash,
        blockNumber,
        logIndex,
        args: { target: ARGS.recipient, token, amount: 7n },
      }))

describe("L1SwapEscrowReader.executedLog", () => {
  it.each(["EscrowExecuted", "SwapEscrowExecuted"])(
    "finds this escrow's %s log, past another escrow's",
    async (eventName) => {
      const c = client(
        async () => ({}),
        chain([
          { address: FACTORY, eventName, escrow: `0x${"99".repeat(20)}`, transactionHash: "0x01" },
          { address: FACTORY, eventName, escrow: ESCROW, transactionHash: "0x02" },
        ]),
      )
      const reader = new L1SwapEscrowReader(c, { dai: DAI })
      await expect(reader.executedLog(FACTORY, ESCROW)).resolves.toMatchObject({ txHash: "0x02" })
    },
  )

  it("skips runs logged before the release, even in its block, and takes the first after it", async () => {
    const run = (transactionHash: string, blockNumber: bigint, logIndex: number) => ({
      address: FACTORY,
      eventName: "EscrowExecuted",
      escrow: ESCROW,
      transactionHash,
      blockNumber,
      logIndex,
    })
    const c = client(
      async () => ({}),
      chain([
        run("0x05", 90n, 0),
        // A stranger's run in the release's block, earlier in its order.
        run("0x06", 95n, 3),
        run("0x08", 97n, 1),
        run("0x07", 95n, 9),
      ]),
    )
    const reader = new L1SwapEscrowReader(c, { dai: DAI })
    await expect(
      reader.executedLog(FACTORY, ESCROW, { blockNumber: 95n, logIndex: 4 }),
    ).resolves.toEqual({ txHash: "0x07", blockNumber: 95n, logIndex: 9 })
    await expect(reader.executedLog(FACTORY, ESCROW)).resolves.toMatchObject({ txHash: "0x05" })
  })

  it("finds the first run after a release older than the window, ahead of a later one", async () => {
    const run = (transactionHash: string, blockNumber: bigint) => ({
      address: FACTORY,
      eventName: "EscrowExecuted",
      escrow: ESCROW,
      transactionHash,
      blockNumber,
    })
    // The head is 100 and the window 20 blocks: the release at 10 and its run at 12 are older.
    const c = client(async () => ({}), chain([run("0x0c", 12n), run("0x5f", 95n)]))
    const reader = new L1SwapEscrowReader(c, {
      dai: DAI,
      maxLookbackBlocks: 20n,
      logRangeBlocks: 5n,
    })
    await expect(
      reader.executedLog(FACTORY, ESCROW, { blockNumber: 10n, logIndex: 4 }),
    ).resolves.toMatchObject({ txHash: "0x0c" })
    // Nothing within a window after the release: the window before the head still counts.
    const late = client(async () => ({}), chain([run("0x5f", 95n)]))
    await expect(
      new L1SwapEscrowReader(late, {
        dai: DAI,
        maxLookbackBlocks: 20n,
        logRangeBlocks: 5n,
      }).executedLog(FACTORY, ESCROW, { blockNumber: 10n, logIndex: 4 }),
    ).resolves.toMatchObject({ txHash: "0x5f" })
  })

  it("is undefined when no execution log is in the window", async () => {
    const reader = new L1SwapEscrowReader(
      client(async () => ({})),
      { dai: DAI },
    )
    await expect(reader.executedLog(FACTORY, ESCROW)).resolves.toBeUndefined()
  })

  it("lets an RPC failure through instead of reading it as no log", async () => {
    const c = client(
      async () => ({}),
      async () => {
        throw new HttpRequestError({ url: "http://rpc", details: "socket hang up" })
      },
    )
    const reader = new L1SwapEscrowReader(c, { dai: DAI })
    await expect(reader.executedLog(FACTORY, ESCROW)).rejects.toThrow(/socket hang up/)
  })

  it("scans to the live head, not a cached one, so the latest block's execution is found", async () => {
    const c = {
      ...(client(
        async () => ({}),
        async ({ toBlock }) =>
          toBlock !== undefined && toBlock >= 101n
            ? [{ transactionHash: "0x03", blockNumber: 101n, logIndex: 0 }]
            : [],
      ) as object),
      // viem answers from its cache unless told not to; the execution landed in block 101.
      getBlockNumber: vi.fn(async (args?: { cacheTime?: number }) =>
        args?.cacheTime === 0 ? 101n : 100n,
      ),
    } as never
    const reader = new L1SwapEscrowReader(c, { dai: DAI })
    await expect(reader.executedLog(FACTORY, ESCROW)).resolves.toMatchObject({ txHash: "0x03" })
  })
})

describe("L1SwapEscrowReader.recoveredLog", () => {
  it.each(["EscrowRecovered", "SwapEscrowRecovered"])(
    "finds the escrow's own %s log, with what it moved",
    async (eventName) => {
      const c = client(
        async () => ({}),
        chain([
          { address: `0x${"99".repeat(20)}`, eventName, transactionHash: "0x01" },
          { address: ESCROW, eventName, transactionHash: "0x02", blockNumber: 99n, logIndex: 2 },
        ]),
      )
      const reader = new L1SwapEscrowReader(c, { dai: DAI })
      await expect(reader.recoveredLog(ESCROW)).resolves.toEqual({
        txHash: "0x02",
        blockNumber: 99n,
        logIndex: 2,
        target: ARGS.recipient,
        token: DAI,
        amount: 7n,
      })
    },
  )

  it("takes only the given token's recovery after the given log", async () => {
    const USDC = "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48"
    const recovered = (transactionHash: string, blockNumber: bigint, token: string) => ({
      address: ESCROW,
      eventName: "EscrowRecovered",
      transactionHash,
      blockNumber,
      token,
    })
    const c = client(
      async () => ({}),
      chain([
        recovered("0x01", 96n, USDC),
        recovered("0x02", 98n, DAI),
        recovered("0x03", 99n, USDC),
      ]),
    )
    const reader = new L1SwapEscrowReader(c, { dai: DAI })
    await expect(
      reader.recoveredLog(ESCROW, { after: { blockNumber: 97n, logIndex: 0 }, token: USDC }),
    ).resolves.toMatchObject({ txHash: "0x03", token: USDC })
  })

  it("is undefined when no recovery log is in the window", async () => {
    const reader = new L1SwapEscrowReader(
      client(async () => ({})),
      { dai: DAI },
    )
    await expect(reader.recoveredLog(ESCROW)).resolves.toBeUndefined()
  })

  it("lets an RPC failure through instead of reading it as no log", async () => {
    const c = client(
      async () => ({}),
      async () => {
        throw new HttpRequestError({ url: "http://rpc", details: "socket hang up" })
      },
    )
    const reader = new L1SwapEscrowReader(c, { dai: DAI })
    await expect(reader.recoveredLog(ESCROW)).rejects.toThrow(/socket hang up/)
  })
})

describe("L1SwapEscrowReader.logsIn", () => {
  const OTHER = `0x${"99".repeat(20)}`
  const TX = `0x${"ab".repeat(32)}` as Hex
  const selector = (abi: unknown, name: string) =>
    toEventSelector(getAbiItem({ abi: abi as Abi, name }) as AbiEvent)
  const executed = (address: string, escrow: string) => ({
    address,
    topics: [selector(SwapEscrowFactoryAbi, "EscrowExecuted"), pad(escrow as Hex)],
    data: encodeAbiParameters([{ type: "address" }], [ARGS.recipient]),
  })
  const recovered = (address: string) => ({
    address,
    topics: [selector(SwapEscrowAbi, "EscrowRecovered"), pad(DAI), pad(ARGS.recipient)],
    data: encodeAbiParameters([{ type: "uint256" }], [1n]),
  })
  /** A client whose receipt for `TX` holds `logs`, in that order, in block 120. */
  const receiptOf = (logs: { address: string; topics: Hex[]; data: Hex }[]) =>
    ({
      ...(client(async () => ({})) as object),
      getTransactionReceipt: vi.fn(async ({ hash }: { hash: Hex }) => ({
        logs:
          hash === TX
            ? logs.map((log, logIndex) => ({
                ...log,
                logIndex,
                blockNumber: 120n,
                transactionHash: TX,
              }))
            : [],
      })),
    } as never)

  it("reads the factory's run of the escrow and the escrow's recovery from the tx's own logs", async () => {
    const reader = new L1SwapEscrowReader(
      receiptOf([
        executed(OTHER, ESCROW),
        executed(FACTORY, OTHER),
        executed(FACTORY, ESCROW),
        recovered(OTHER),
        recovered(ESCROW),
      ]),
      { dai: DAI },
    )
    await expect(reader.logsIn(TX, FACTORY, ESCROW)).resolves.toEqual({
      executed: { txHash: TX, blockNumber: 120n, logIndex: 2 },
      recovered: {
        txHash: TX,
        blockNumber: 120n,
        logIndex: 4,
        target: getAddress(ARGS.recipient),
        token: getAddress(DAI),
        amount: 1n,
      },
    })
  })

  it("is empty for a tx that logged neither", async () => {
    const reader = new L1SwapEscrowReader(receiptOf([executed(FACTORY, ESCROW)]), { dai: DAI })
    await expect(reader.logsIn(`0x${"cd".repeat(32)}`, FACTORY, ESCROW)).resolves.toEqual({})
  })
})

describe("L1SwapEscrowReader reads", () => {
  it("reads the escrow's DAI balance and code presence", async () => {
    const c = client(async () => ({}))
    const reader = new L1SwapEscrowReader(c, { dai: DAI })
    await expect(reader.daiBalance(ESCROW)).resolves.toBe(7n)
    await expect(reader.isDeployed(ESCROW)).resolves.toBe(true)
    ;(c as { getCode: ReturnType<typeof vi.fn> }).getCode.mockResolvedValueOnce(undefined)
    await expect(reader.isDeployed(ESCROW)).resolves.toBe(false)
  })
})

// oxide exports the pre-`EscrowBase` names without a test of its own; the prod v6 factory and escrow
// emit exactly these topics (their bytecode carries them).
describe("the legacy swap-escrow events", () => {
  it.each([
    [
      "SwapEscrowExecuted",
      "EscrowExecuted",
      SwapEscrowFactoryAbi,
      "0xe2a7af9cee4346563aea77a4704d23c228387fb042a1890f6f97b13062ad030a",
    ],
    [
      "SwapEscrowRecovered",
      "EscrowRecovered",
      SwapEscrowAbi,
      "0xf5850287af0ca862510157c5cab36241cee76b2b995cdcdc15349df1053ae9b8",
    ],
  ] as const)("%s keeps its topic and the inputs of %s", (legacyName, currentName, abi, topic) => {
    type Input = { name?: string; type: string; indexed?: boolean }
    const shape = (inputs: readonly Input[]) =>
      inputs.map(({ name, type, indexed }) => ({ name, type, indexed: indexed === true }))
    const legacy = getAbiItem({
      abi: LegacySwapEscrowEventsAbi as Abi,
      name: legacyName,
    }) as AbiEvent
    const current = getAbiItem({ abi: abi as Abi, name: currentName }) as AbiEvent
    expect(toEventSelector(legacy)).toBe(topic)
    expect(shape(legacy.inputs)).toEqual(shape(current.inputs))
  })
})
