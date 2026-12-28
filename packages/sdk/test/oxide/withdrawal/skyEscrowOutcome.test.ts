import {
  createPublicClient,
  custom,
  encodeAbiParameters,
  getAddress,
  numberToHex,
  pad,
  toEventSelector,
  type Address,
  type Hex,
} from "viem"
import { describe, expect, it } from "vitest"
import { readSkyEscrowOutcome } from "../../../src/oxide/withdrawal/skyEscrowOutcome.js"

const ESCROW = getAddress("0x58137d41674545eb61420bd4a3d7bb97fbe06630")
const DAI = getAddress("0x6b175474e89094c44da98b954eedeac495271d0f")
const SUSDS = getAddress("0xa3931d71877c0e7a3148cb7eb4463524fec27fbd")
const TO = getAddress(`0x${"0d".repeat(20)}`)
const RELEASE = { blockNumber: 100n, logIndex: 10 }

interface RawLog {
  topics: Hex[]
  data: Hex
}

/** The log a mainnet escrow made as it ran, in 0x347ccc7e4b81c37c170d089274ea9120b9f8f5ec1ed4891a1e2b90d2630d97ba. */
const RUN: RawLog = {
  topics: [
    "0x4f4e3de3239118d4773400223c53286fa8282eccf5800d0666034c0cab34b7a6",
    "0x0000000000000000000000000000000000000000000000000000000000000001",
    "0x0000000000000000000000005ece3b4ebe7137b1b6f92406de17d9816d585c1c",
  ],
  data: "0x00000000000000000000000000000000000000000000007912d091a50135cb4a00000000000000000000000000000000000000000000007912d091a50135cb4a",
}
const RUN_DAI = 0x7912d091a50135cb4an

const recoveryOf = (token: Address): RawLog => ({
  topics: [toEventSelector("EscrowRecovered(address,address,uint256)"), pad(token), pad(TO)],
  data: encodeAbiParameters([{ type: "uint256" }], [5n]),
})

const txAt = (block: bigint, index: number) => pad(numberToHex(block * 1_000n + BigInt(index)))

/** The outcome of an escrow whose node answers `logs`, each at its block and log index. */
const outcomeOf = (logs: readonly (readonly [bigint, number, RawLog])[]) => {
  const answer = logs.map(([block, index, log]) => ({
    ...log,
    address: ESCROW,
    blockNumber: numberToHex(block),
    logIndex: numberToHex(index),
    transactionIndex: "0x0",
    transactionHash: txAt(block, index),
    blockHash: pad("0x01"),
    removed: false,
  }))
  const request = async ({ method }: { method: string }) => {
    if (method !== "eth_getLogs") throw new Error(`unexpected ${method}`)
    return answer
  }
  const client = createPublicClient({ transport: custom({ request }) })
  const range = { fromBlock: 0n, toBlock: 200n }
  return readSkyEscrowOutcome(client, { escrow: ESCROW, token: DAI, release: RELEASE, ...range })
}

const ran = (blockNumber: bigint, logIndex: number) => ({
  kind: "ran",
  assets: RUN_DAI,
  txHash: txAt(blockNumber, logIndex),
  blockNumber,
  logIndex,
})

describe("readSkyEscrowOutcome", () => {
  it.each([
    ["nothing while no log follows its release", [[100n, 9, RUN]], undefined],
    ["a run later in its release's block", [[100n, 11, RUN]], ran(100n, 11)],
    [
      "the first run after its release",
      [
        [99n, 50, RUN],
        [101n, 3, RUN],
        [102n, 1, RUN],
      ],
      ran(101n, 3),
    ],
    [
      "a run after a recovery of another token",
      [
        [101n, 0, recoveryOf(SUSDS)],
        [101n, 1, RUN],
      ],
      ran(101n, 1),
    ],
    [
      "its DAI's recovery before a stranger's later run",
      [
        [101n, 0, recoveryOf(DAI)],
        [102n, 0, RUN],
      ],
      { kind: "recovered", to: TO, txHash: txAt(101n, 0), blockNumber: 101n, logIndex: 0 },
    ],
  ] as const)("reads %s", async (_name, logs, outcome) => {
    expect(await outcomeOf(logs)).toEqual(outcome)
  })
})
