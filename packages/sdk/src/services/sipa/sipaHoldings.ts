/**
 * What many SIPAs hold, read in one compact request. An `eth_call` runs `HoldingsReader`, which
 * takes each address once and answers the balances above zero, so a pass over 1,440 addresses sends
 * about 70 KB. Multicall3 takes a whole call for each address and token, about 450 bytes of request
 * each.
 */
import { BaseError, HttpRequestError, type Address, type PublicClient } from "viem"
import { chunk } from "@aztec-labs/foundation/collection"
import { createLogger } from "@aztec-labs/foundation/log"
import { diagnosticText, scrubErrorText } from "@obsidion/core/errors"
import { decodeHoldingsRead, encodeHoldingsRead } from "@obsidion/l1-contracts/holdings_reader.js"

const log = createLogger("wallet-sdk:sipa-holdings")

/**
 * Balances one call reads. Each costs about 3,500 gas, and one above zero about 15,000 more, as the
 * EVM charges 200 gas for each byte of the answer. So a call that finds up to about 100 above zero
 * stays within the 2^24 a node may hold it to, as it does a transaction. Publicnode, the production
 * L1 RPC, ends a call at 50M.
 */
const READS_PER_CALL = 4_000

/** Addresses one call takes: an EVM refuses creation code over 49,152 bytes. */
const HOLDERS_PER_CALL = 2_000

export interface SipaHoldings {
  /** The head's timestamp, seconds. */
  timestamp: bigint
  /**
   * Each SIPA's balance of each token, and its ETH under `zeroAddress`, keyed in lower case. A read
   * that failed is absent, and so is a SIPA whose call failed, so the caller can read it again.
   */
  balances: Map<string, Map<string, bigint>>
}

/** The RPC refused a compact read, or never answered it. */
export class SipaHoldingsUnreadError extends Error {
  constructor(error: unknown) {
    super(`Could not read the balances: ${reasonOf(error)}`)
    this.name = "SipaHoldingsUnreadError"
  }
}

/**
 * Each of `sipas`' balance of each of `tokens` plus its ETH, at the head. The calls leave together,
 * so a batching transport sends them as one request. Throws a {@link SipaHoldingsUnreadError} when
 * none of them could be read.
 */
export async function readSipaHoldings(
  publicClient: PublicClient,
  sipas: readonly Address[],
  tokens: readonly Address[],
): Promise<SipaHoldings> {
  const size = Math.min(HOLDERS_PER_CALL, Math.floor(READS_PER_CALL / (tokens.length + 1)))
  // With no address, one call still reads the timestamp.
  const parts = sipas.length ? chunk([...sipas], size) : [[]]
  const reads = await Promise.allSettled(
    parts.map((part) => readCompact(publicClient, part, tokens)),
  )
  const answers = reads.flatMap((read) => (read.status === "fulfilled" ? [read.value] : []))
  const errors = reads.flatMap((read) =>
    read.status === "rejected" ? [new SipaHoldingsUnreadError(read.reason)] : [],
  )
  if (!answers[0]) throw errors[0]
  for (const error of errors) log.warn(error.message)
  return {
    timestamp: answers[0].timestamp,
    balances: new Map(answers.flatMap(({ balances }) => [...balances])),
  }
}

async function readCompact(
  publicClient: PublicClient,
  sipas: readonly Address[],
  tokens: readonly Address[],
): Promise<SipaHoldings> {
  const { data } = await publicClient.call({ data: encodeHoldingsRead(tokens, sipas) })
  // An RPC that takes the missing recipient for an address with no code answers nothing.
  return decodeHoldingsRead(data ?? "0x", tokens, sipas)
}

/** What the RPC said, without addresses. viem's message holds the whole call before the reason. */
function reasonOf(error: unknown): string {
  if (!(error instanceof BaseError)) return scrubErrorText(diagnosticText(error))
  const http = error.walk((e) => e instanceof HttpRequestError) as HttpRequestError | null
  const said = [http?.status, error.shortMessage, error.details]
  return scrubErrorText(said.filter(Boolean).join(" "))
}
