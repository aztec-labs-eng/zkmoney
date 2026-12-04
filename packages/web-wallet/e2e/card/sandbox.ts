/**
 * The recorder's side of the card sandbox (SANDBOX_CARD=1 pnpm sandbox:up). The control routes of the false Reap
 * server act as Reap and as a merchant. They listen on the control port of the card start file, which the wallet dev
 * server does not proxy. The recorder calls the cardholder API through the dev server, as the wallet does.
 */

/** The health and control port of the card start file (vendor/zkmoney-card/e2e/sandbox/start.ts). */
export const CARD_CONTROL_ORIGIN = process.env.CARD_CONTROL_ORIGIN ?? "http://127.0.0.1:5110"

/** What the false Reap server answers to a simulation. */
export interface Simulation {
  transactionId: string
  outcome: "authorized" | "declined" | "reversed" | "settled" | "refunded"
}

async function control<T>(path: string, body: object): Promise<T> {
  const response = await fetch(`${CARD_CONTROL_ORIGIN}${path}`, {
    method: "POST",
    body: JSON.stringify(body),
  })
  const answer: unknown = await response.json()
  if (!response.ok)
    throw new Error(`POST ${path} answered ${response.status}: ${JSON.stringify(answer)}`)
  return answer as T
}

/** Throws when the card services of the sandbox do not answer. */
export async function expectCardSandbox(): Promise<void> {
  const response = await fetch(`${CARD_CONTROL_ORIGIN}/health`).catch(() => undefined)
  if (!response?.ok) {
    throw new Error(
      `The card services do not answer at ${CARD_CONTROL_ORIGIN}. Run SANDBOX_CARD=1 pnpm sandbox:up first.`,
    )
  }
}

/** Reap approves or declines the application of the cardholder, whose ID is its account address. */
export const decide = (cardholderId: string, approved: boolean) =>
  control<{ status: string }>("/sandbox/decide", { cardholderId, approved })

/** A merchant asks for `cents` on the card. The card service decides. */
export const authorize = (cardId: string, cents: number) =>
  control<Simulation>("/sandbox/simulate/authorize", { cardId, cents })

export const settle = (transactionId: string, cents: number) =>
  control<Simulation>("/sandbox/simulate/settle", { transactionId, cents })

export const refund = (transactionId: string, cents: number) =>
  control<Simulation>("/sandbox/simulate/refund", { transactionId, cents })

/**
 * The time of the latest L1 block, in milliseconds. The sandbox block ticker moves the chain clock a slot each block,
 * so the chain runs ahead of the wall clock.
 */
export async function chainTimeMs(
  rpc = process.env.L1_RPC_URL ?? "http://127.0.0.1:8545",
): Promise<number> {
  const response = await fetch(rpc, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "eth_getBlockByNumber",
      params: ["latest", false],
    }),
  })
  const { result } = (await response.json()) as { result: { timestamp: string } }
  return Number(BigInt(result.timestamp)) * 1000
}
