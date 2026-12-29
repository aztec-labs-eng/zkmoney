/**
 * What many SIPAs hold, read in one compact request. An `eth_call` runs `HoldingsReader`, which
 * takes each address once and answers the balances above zero, so a pass over 1,440 addresses sends
 * about 70 KB. Multicall3 takes a whole call for each address and token, about 450 bytes of request
 * each.
 */
import {
  BaseError,
  HttpRequestError,
  TimeoutError,
  type Address,
  type Hex,
  type PublicClient,
} from "viem"
import { chunk } from "@aztec-labs/foundation/collection"
import { createLogger } from "@aztec-labs/foundation/log"
import { diagnosticText, scrubErrorText } from "@obsidion/core/errors"
import { decodeHoldingsRead, encodeHoldingsRead } from "@obsidion/l1-contracts/holdings_reader.js"
import { readSipaHoldingsAtHead } from "./sipaClaim.js"

const log = createLogger("wallet-sdk:sipa-holdings")

/**
 * Balances one call reads. A balance costs about 3,500 gas, and publicnode, the production L1 RPC,
 * ends a call at 50M. This stays within the 2^24 a node may hold a call to, as it does a
 * transaction.
 */
const READS_PER_CALL = 4_000

/** Addresses one call takes: an EVM refuses creation code over 49,152 bytes. */
const HOLDERS_PER_CALL = 2_000

export interface SipaHoldings {
  /** The head's timestamp, seconds. */
  timestamp: bigint
  /**
   * Each SIPA's balance of each token, and its ETH under `zeroAddress`, keyed in lower case. A read
   * that failed is absent, and so is a SIPA whose call got no answer, so the caller can retry it.
   */
  balances: Map<string, Map<string, bigint>>
}

/**
 * Each of `sipas`' balance of each of `tokens` plus its ETH, at the head. The calls leave together,
 * so a batching transport sends them as one request. A call the RPC refuses is read again through
 * Multicall3. Throws when no call could be read.
 */
export async function readSipaHoldings(
  publicClient: PublicClient,
  sipas: readonly Address[],
  tokens: readonly Address[],
): Promise<SipaHoldings> {
  const size = Math.min(HOLDERS_PER_CALL, Math.floor(READS_PER_CALL / (tokens.length + 1)))
  const reads = await Promise.allSettled(
    chunk([...sipas], size).map((part) =>
      readCompact(publicClient, part, tokens).catch((error: unknown) => {
        if (unanswered(error)) throw error
        log.warn(`compact read refused: ${reasonOf(error)}`)
        return readSipaHoldingsAtHead(
          publicClient,
          part.map((sipa) => ({ sipa, tokens })),
        )
      }),
    ),
  )
  const answers = reads.flatMap((read) => (read.status === "fulfilled" ? [read.value] : []))
  const failures = reads.flatMap((read) => (read.status === "rejected" ? [read] : []))
  if (!answers[0]) throw failures[0]?.reason
  for (const { reason } of failures) log.warn(`some balances unread: ${reasonOf(reason)}`)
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
  return decodeHoldingsRead(data ?? ("0x" as Hex), tokens, sipas)
}

/** What the RPC said, without addresses. viem's message holds the whole call before the reason. */
function reasonOf(error: unknown): string {
  if (!(error instanceof BaseError)) return scrubErrorText(diagnosticText(error))
  const http = error.walk((e) => e instanceof HttpRequestError) as HttpRequestError | null
  const said = [http?.status, error.shortMessage, error.details]
  return scrubErrorText(said.filter(Boolean).join(" "))
}

/**
 * Whether the RPC never answered: the connection failed or timed out. That says nothing about the
 * compact call, and Multicall3's request is about 75 times larger, so it would fare no better. An
 * answer that is not JSON is a refusal. A browser shows a refusal without CORS headers as a failed
 * connection, so that one counts as no answer.
 */
const unanswered = (error: unknown) =>
  error instanceof BaseError &&
  !!error.walk(
    (e) =>
      e instanceof TimeoutError ||
      (e instanceof HttpRequestError &&
        e.status === undefined &&
        !(e.cause instanceof SyntaxError)),
  )
