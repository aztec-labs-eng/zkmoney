/**
 * The HTTP client of the Card System's test-environment routes (`card-sim`). They exist only on a
 * dev stack that runs an in-memory L2 and the card provider's double, so no money moves.
 *
 * `GET /dev/program` needs no token. Every other route needs the header `x-sim-token`.
 */

/** A test-environment route refused or failed a request. */
export class CardSimError extends Error {
  constructor(readonly status: number, readonly error: string) {
    super(`card sim ${status}: ${error}`)
    this.name = "CardSimError"
  }
}

/** The wallet cannot do this in the test environment. */
export class CardTestModeError extends Error {
  constructor(readonly reason: "unsupported" | "no_sim_token") {
    super(`card test environment: ${reason}`)
    this.name = "CardTestModeError"
  }
}

/**
 * The program values that `GET /dev/program` gives. Amounts are decimal strings of base units, and
 * delays are seconds. The route names the three amounts `rateCapUnits`, `defaultPerTxnUnits` and
 * `defaultPerDayUnits`.
 */
export interface DevProgram {
  token: string
  settlementAccount: string
  registry: string
  rateCap: string
  userChangeDelay: number
  exitDelay: number
  perTxnCap: string
  perDayCap: string
  /** Token decimals. The route does not name them, so 18. */
  decimals: number
  /** The most one transfer moves, in cents. Absent: no limit. */
  maxNoteCents: bigint | undefined
}

const trimUrl = (url: string) => url.replace(/\/+$/, "")

async function readJson(res: Response): Promise<unknown> {
  const text = await res.text()
  try {
    return text ? JSON.parse(text) : {}
  } catch {
    return {}
  }
}

function failure(res: Response, json: unknown): CardSimError {
  const error = (json as { error?: unknown }).error
  return new CardSimError(res.status, typeof error === "string" ? error : "unknown")
}

/** Reads `GET /dev/program`. A missing value is an error: a Vault built with a wrong value has a wrong address. */
export async function fetchDevProgram(simUrl: string, doFetch?: typeof fetch): Promise<DevProgram> {
  const f = doFetch ?? ((...a) => globalThis.fetch(...a))
  const res = await f(`${trimUrl(simUrl)}/dev/program`)
  const json = await readJson(res)
  if (!res.ok) throw failure(res, json)
  const raw = json as Record<string, unknown>
  const need = (key: string): string => {
    const v = raw[key]
    if (v === undefined || v === null) throw new CardSimError(res.status, `program_missing_${key}`)
    return String(v)
  }
  return {
    token: need("token"),
    settlementAccount: need("settlementAccount"),
    registry: need("registry"),
    rateCap: need("rateCapUnits"),
    userChangeDelay: Number(need("userChangeDelay")),
    exitDelay: Number(need("exitDelay")),
    perTxnCap: need("defaultPerTxnUnits"),
    perDayCap: need("defaultPerDayUnits"),
    decimals: raw.decimals === undefined ? 18 : Number(raw.decimals),
    maxNoteCents: raw.maxNoteCents === undefined ? undefined : BigInt(String(raw.maxNoteCents)),
  }
}

export interface CardSimDeps {
  simUrl: string
  /** The sim token, read for each request. Absent: the request is refused before it is sent. */
  token: () => string | undefined
  fetch?: typeof fetch
}

/** `POST <path>` with the sim token. */
export type SimPost = (path: string, body: unknown) => Promise<Record<string, unknown>>

export function createSimPost(deps: CardSimDeps): SimPost {
  const doFetch = deps.fetch ?? ((...a) => globalThis.fetch(...a))
  const base = trimUrl(deps.simUrl)
  return async (path, body) => {
    const token = deps.token()
    if (!token) throw new CardTestModeError("no_sim_token")
    const res = await doFetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-sim-token": token },
      body: JSON.stringify(body),
    })
    const json = await readJson(res)
    if (!res.ok) throw failure(res, json)
    return json as Record<string, unknown>
  }
}

/** What a person does in the sandbox panel: make a purchase, settle it, and refund it. */
export interface CardSim {
  /** The sim token as the person pasted it. The wallet keeps it in memory only. */
  token(): string | undefined
  setToken(token: string | undefined): void
  /** A purchase of `cents` at a merchant of category `mcc`. The Card System answers approved or declined. */
  authorize(input: {
    cardId: string
    cents: bigint
    mcc: string
  }): Promise<{ txnId: string; approved: boolean; reason: string | undefined }>
  settle(txnId: string): Promise<void>
  refund(input: { cardId: string; cents: bigint }): Promise<void>
}

export function createCardSim(deps: { simUrl: string; fetch?: typeof fetch }): CardSim {
  let token: string | undefined
  const post = createSimPost({ ...deps, token: () => token })
  return {
    token: () => token,
    setToken: (t) => {
      token = t?.trim() || undefined
    },
    async authorize({ cardId, cents, mcc }) {
      const r = await post("/sim/authorize", { cardId, amount: Number(cents), mcc })
      return {
        txnId: String(r.txnId),
        approved: r.approved === true,
        reason: typeof r.reason === "string" && r.reason ? r.reason : undefined,
      }
    },
    async settle(txnId) {
      await post("/sim/settle", { txnId })
    },
    async refund({ cardId, cents }) {
      await post("/sim/refund", { cardId, amount: Number(cents) })
    },
  }
}
