import { describe, expect, it } from "vitest"
import {
  decodeFunctionData,
  encodeAbiParameters,
  encodeEventTopics,
  getAddress,
  type Address,
  type Hex,
} from "viem"
import {
  SkyEscrowAbi,
  SkyEscrowFactoryAbi,
  SkyRoute,
} from "@obsidion/app-client/sky/sky_savings.js"
import {
  encodeSkyEscrowDeployOnly,
  readSkyEscrowOutcome,
} from "../../../src/oxide/escrow/skySavings.js"
import { memoryLogsClient, type HeldLog } from "../../utils/memoryLogs.js"

const DAI = "0x6b175474e89094c44da98b954eedeac495271d0f" as Address
const SENDER = "0x0000000000000000000000000000000000000b0b" as Address

describe("Sky escrow exits", () => {
  const args = {
    route: SkyRoute.Unstake,
    recipientCommitment: `0x${"ab".repeat(32)}` as Hex,
    recoveryCommitment: `0x00${"cd".repeat(31)}` as Hex,
    relayerTip: 7n,
    nonce: `0x${"ef".repeat(32)}` as Hex,
  }

  it("deploys the clone without its run", () => {
    const deploy = decodeFunctionData({
      abi: SkyEscrowFactoryAbi,
      data: encodeSkyEscrowDeployOnly(args),
    })
    expect([deploy.functionName, deploy.args[0]]).toEqual(["deploy", args])
  })
})

describe("readSkyEscrowOutcome", () => {
  const ESCROW = getAddress(`0x${"ec".repeat(20)}`)
  const OTHER_ESCROW = getAddress(`0x${"ed".repeat(20)}`)
  const SUSDS = getAddress(`0x${"5d".repeat(20)}`)
  const TO = getAddress(`0x${"7a".repeat(20)}`)
  const TX = `0x${"ce".repeat(32)}` as Hex

  const DAI_AMOUNT = 95n
  const ran = (escrow: Address, blockNumber: bigint): HeldLog => ({
    address: escrow,
    topics: encodeEventTopics({
      abi: SkyEscrowAbi,
      eventName: "SkyEscrowExecuted",
      args: { route: SkyRoute.Stake, tipRecipient: SENDER },
    }) as Hex[],
    data: encodeAbiParameters([{ type: "uint256" }, { type: "uint256" }], [DAI_AMOUNT, 90n]),
    blockNumber,
    transactionHash: TX,
  })
  const recovered = (
    blockNumber: bigint,
    token: Address = DAI,
    at = ESCROW,
    amount = 5n,
  ): HeldLog => ({
    address: at,
    topics: encodeEventTopics({
      abi: SkyEscrowAbi,
      eventName: "EscrowRecovered",
      args: { token, target: TO },
    }) as Hex[],
    data: encodeAbiParameters([{ type: "uint256" }], [amount]),
    blockNumber,
    transactionHash: TX,
  })
  const releasedAt = (blockNumber: bigint, logIndex = 0) => ({ blockNumber, logIndex })
  const read = (logs: HeldLog[], release = releasedAt(4n)) =>
    readSkyEscrowOutcome(memoryLogsClient(logs), {
      escrow: ESCROW,
      fromBlock: 5n,
      toBlock: 9n,
      release,
      token: DAI,
    })
  const ranAt = (blockNumber: bigint, logIndex = 0) => ({
    kind: "ran",
    assets: DAI_AMOUNT,
    txHash: TX,
    blockNumber,
    logIndex,
  })

  it.each([
    { name: "another escrow's run", logs: [ran(OTHER_ESCROW, 6n)] },
    { name: "another escrow's recovery", logs: [recovered(6n, DAI, OTHER_ESCROW)] },
    { name: "a run and a recovery before the range", logs: [ran(ESCROW, 4n), recovered(4n)] },
    { name: "a run and a recovery past the range", logs: [ran(ESCROW, 10n), recovered(10n)] },
  ])("reads nothing while the escrow waits, over $name", async ({ logs }) => {
    expect(await read(logs)).toBeUndefined()
  })

  it("reads the run, its DAI and its log at either end of the range", async () => {
    expect(await read([ran(ESCROW, 5n)])).toEqual(ranAt(5n))
    expect(await read([ran(ESCROW, 9n)])).toEqual(ranAt(9n))
  })

  // Anyone can fund and run the escrow before its release; the run after the release is the move's.
  it("reads only the first run logged after the release, in its block by log index", async () => {
    const release = releasedAt(7n, 1)
    const stranger = [ran(ESCROW, 6n), ran(ESCROW, 7n), recovered(7n, DAI, OTHER_ESCROW)]
    expect(await read([...stranger, ran(ESCROW, 7n), ran(ESCROW, 8n)], release)).toEqual(
      ranAt(7n, 2),
    )
    expect(await read([...stranger, ran(ESCROW, 8n)], release)).toEqual(ranAt(8n))
    expect(await read(stranger, release)).toBeUndefined()
  })

  // Anyone can submit the release, in a tx of their own that runs the escrow before it.
  it("reads nothing of a run logged before the release in its block, its tx included", async () => {
    const release = releasedAt(7n, 1)
    expect(await read([ran(ESCROW, 7n)], release)).toBeUndefined()
    expect(await read([ran(ESCROW, 7n), ran(OTHER_ESCROW, 7n), ran(ESCROW, 7n)], release)).toEqual(
      ranAt(7n, 2),
    )
  })

  it("reads a recovery after a stranger's run before the release", async () => {
    expect(await read([ran(ESCROW, 5n), recovered(8n)], releasedAt(6n))).toMatchObject({
      kind: "recovered",
      recoveries: [{ blockNumber: 8n }],
    })
  })

  it("reads nothing of a recovery before the release, which took back none of what it paid", async () => {
    expect(await read([recovered(5n)], releasedAt(6n))).toBeUndefined()
  })

  // Anyone can fund and run the escrow once its user took the release's DAI back (ZKM-1967).
  it("reads a recovery after the release over a stranger's later run", async () => {
    expect(await read([recovered(7n), ran(ESCROW, 8n)], releasedAt(6n))).toMatchObject({
      kind: "recovered",
      recoveries: [{ blockNumber: 7n }],
    })
  })

  it("reads every recovery of its token in the range, in log order: what each took back, whom it paid and when", async () => {
    const logs = [recovered(6n, SUSDS, ESCROW, 3n), recovered(7n), recovered(8n, DAI, ESCROW, 4n)]
    expect(await read(logs)).toEqual({
      kind: "recovered",
      recoveries: [
        { txHash: TX, token: getAddress(DAI), amount: 5n, to: TO, blockNumber: 7n },
        { txHash: TX, token: getAddress(DAI), amount: 4n, to: TO, blockNumber: 8n },
      ],
    })
  })

  it("reads a run over a recovery of another token before it", async () => {
    expect(await read([recovered(6n, SUSDS), ran(ESCROW, 7n)])).toEqual(ranAt(7n))
  })

  it("reads a run over a later recovery", async () => {
    expect(await read([ran(ESCROW, 6n), recovered(8n)])).toEqual(ranAt(6n))
  })
})
