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
import { BALANCE_CALLS_PER_MULTICALL, readSipaHoldingsAtHead } from "./sipaClaim.js"

const log = createLogger("wallet-sdk:sipa-holdings")

/**
 * Balances one call reads. A balance costs about 3,500 gas, and publicnode, the production L1 RPC,
 * ends a call at 50M. This stays within the 2^24 a node may hold a call to, as it does a
 * transaction.
 */
const READS_PER_CALL = 4_000

/** Addresses one call takes: an EVM refuses creation code over 49,152 bytes. */
const HOLDERS_PER_CALL = 2_000

/**
 * Unanswered compact reads since the last that answered for a SIPA, before Multicall3 reads it. A
 * scan runs every 12 to 60 s, so three outlast a short loss of signal and hold a payment up about
 * three minutes.
 */
const UNANSWERED_READS = 3

/** The most reads in a row that skip a way of reading that got nothing: one in ten still tries it. */
const MOST_READS_SKIPPED = 9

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
 * Each of `sipas`' balance of each of `tokens` plus its ETH, at the head. Throws when no call could
 * be read.
 */
export type SipaHoldingsReader = (
  publicClient: PublicClient,
  sipas: readonly Address[],
  tokens: readonly Address[],
) => Promise<SipaHoldings>

/**
 * A reader for passes that repeat over one RPC. The compact calls leave together, so a batching
 * transport sends them as one request. Multicall3 reads the SIPAs of a call the RPC refuses.
 *
 * A call the RPC never answers says less: the connection may have failed, and Multicall3's requests
 * are about 75 times larger. But a browser shows a refusal without CORS headers the same way, so an
 * RPC that always refuses like that must not hide a payment. Multicall3 reads an unanswered SIPA at
 * once when no compact read here ever answered for it, and after `UNANSWERED_READS` otherwise.
 *
 * Passes that read far fewer SIPAs take a reader of their own: an RPC may answer their small reads
 * and drop the large ones, and each answer would clear what this one learned.
 */
export function createSipaHoldingsReader(): SipaHoldingsReader {
  /** Compact reads that got no answer so far, and how many had when one last answered for a SIPA. */
  let unansweredReads = 0
  const answeredAt = new Map<string, number>()
  const compact = createBackoff()
  const multicall = createBackoff()
  const readInTurn = createMulticallReader()

  const overdue = (sipa: Address) => {
    const since = answeredAt.get(sipa.toLowerCase())
    return since === undefined || unansweredReads - since >= UNANSWERED_READS
  }

  return async (publicClient, sipas, tokens) => {
    const first = compact.skips() ? undefined : await readCompactCalls(publicClient, sipas, tokens)
    if (first?.unanswered.length) unansweredReads += 1
    for (const { balances } of first?.answers ?? [])
      for (const sipa of balances.keys()) answeredAt.set(sipa, unansweredReads)
    if (first?.answers.length) compact.answered()

    const left = first ? [...first.refused, ...first.unanswered.filter(overdue)] : sipas
    const due = left.length && !multicall.skips() ? left : []
    const second = await readInTurn(publicClient, due, tokens)
    if (second.answers.length) {
      multicall.answered()
      if (first && !first.answers.length) compact.failed()
    } else if (due.length) {
      multicall.failed()
      compact.retry()
    } else if (!first?.error) multicall.answered()

    const answers = [...(first?.answers ?? []), ...second.answers]
    if (!answers[0]) throw second.error ?? first?.error
    return {
      timestamp: answers[0].timestamp,
      balances: new Map(answers.flatMap(({ balances }) => [...balances])),
    }
  }
}

/** How many reads skip a way of reading after each one that got nothing: 0, 1, 3, 7, then 9. */
function createBackoff() {
  let next = 0
  let left = 0
  return {
    /** Whether this read skips it. */
    skips: () => left > 0 && left-- > 0,
    failed() {
      left = next
      next = Math.min(2 * next + 1, MOST_READS_SKIPPED)
    },
    retry() {
      left = 0
    },
    answered() {
      left = next = 0
    },
  }
}

/** Every SIPA through compact calls sent together, with those the RPC refused or never answered. */
async function readCompactCalls(
  publicClient: PublicClient,
  sipas: readonly Address[],
  tokens: readonly Address[],
) {
  const size = Math.min(HOLDERS_PER_CALL, Math.floor(READS_PER_CALL / (tokens.length + 1)))
  const read = {
    answers: [] as SipaHoldings[],
    refused: [] as Address[],
    unanswered: [] as Address[],
    error: undefined as unknown,
  }
  await Promise.all(
    chunk([...sipas], size).map(async (part) => {
      try {
        read.answers.push(await readCompact(publicClient, part, tokens))
      } catch (error) {
        const outcome = unanswered(error) ? "unanswered" : "refused"
        log.warn(`compact read ${outcome}: ${reasonOf(error)}`)
        read[outcome].push(...part)
        read.error = error
      }
    }),
  )
  return read
}

/**
 * Reads SIPAs through Multicall3, one call and one request at a time, up to the first that fails, so
 * an RPC that is down is asked for one group and not all. Those read longest ago go first, and a
 * group that fails first goes last, so an RPC that takes only a few in a row still gets to every
 * SIPA.
 */
function createMulticallReader() {
  const turns = new Map<string, number>()
  let turn = 0
  const turnOf = (sipa: Address) => turns.get(sipa.toLowerCase()) ?? 0
  const toBack = (sipas: readonly Address[]) => {
    turn += 1
    for (const sipa of sipas) turns.set(sipa.toLowerCase(), turn)
  }

  return async (
    publicClient: PublicClient,
    sipas: readonly Address[],
    tokens: readonly Address[],
  ): Promise<{ answers: SipaHoldings[]; error?: unknown }> => {
    // One of the calls reads the timestamp.
    const size = Math.max(1, Math.floor((BALANCE_CALLS_PER_MULTICALL - 1) / (tokens.length + 1)))
    const ordered = [...sipas].sort((a, b) => turnOf(a) - turnOf(b))
    const answers: SipaHoldings[] = []
    for (const group of chunk(ordered, size)) {
      try {
        const holdings = group.map((sipa) => ({ sipa, tokens }))
        answers.push(await readSipaHoldingsAtHead(publicClient, holdings))
      } catch (error) {
        log.warn(`Multicall3 read failed: ${reasonOf(error)}`)
        if (!answers.length) toBack(group)
        return { answers, error }
      }
      toBack(group)
    }
    return { answers }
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
 * Whether the RPC never answered: the connection failed or timed out. An answer that is not JSON is
 * a refusal, and a browser shows a refusal without CORS headers as a failed connection.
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
