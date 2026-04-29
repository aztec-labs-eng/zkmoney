import { RELAYER_URL } from "src/config/relayer"

// ── Types ─────────────────────────────────────────────────────────────────────

export interface SetupRequest {
  authorization: {
    contractAddress: string
    chainId: number
    nonce: number
    r: string
    s: string
    yParity?: number
    v?: string
  }
  initSignature: string
  eoaAddress: string
  recipientHash: string
  derivationIndex: number
}

export interface SetupResponse {
  eoaAddress: string
  recipientHash: string
  txHash: string
}

export interface BalanceResponse {
  eoaAddress: string
  balance: string
}

export interface SweepRequest {
  eoaAddress: string
  recipient: string
  derivationIndex: number
  claimPrivate: boolean
  commitment: string
  fromClaimable: string
  untilClaimable: string
  registryAddress?: string
  paylinkSecret?: string
  paylinkAmount?: string
  paylinkToken?: string
  paylinkType?: string
  senderHash?: string
  l1SenderAddress?: string
}

export interface SweepJobResponse {
  jobId: string
  status: "pending" | "running" | "done" | "failed"
  result?: {
    sweepTxHash: string
    claimTxHash: string
    amount: string
  }
  error?: string
}

// ── API Client ────────────────────────────────────────────────────────────────

function replaceBigInt(_key: string, value: unknown): unknown {
  return typeof value === "bigint" ? value.toString() : value
}

export async function postSetup(body: SetupRequest): Promise<SetupResponse> {
  const res = await fetch(`${RELAYER_URL}/setup`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body, replaceBigInt),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error((err as { error: string }).error ?? `Setup failed: ${res.status}`)
  }
  return res.json()
}

export async function getBalance(eoaAddress: string): Promise<BalanceResponse> {
  const res = await fetch(`${RELAYER_URL}/balance/${eoaAddress}`)
  if (!res.ok) {
    throw new Error(`Balance check failed: ${res.status}`)
  }
  return res.json()
}

export async function postSweep(body: SweepRequest): Promise<SweepJobResponse> {
  const res = await fetch(`${RELAYER_URL}/sweep`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error((err as { error: string }).error ?? `Sweep failed: ${res.status}`)
  }
  return res.json()
}

export async function getSweepJob(jobId: string): Promise<SweepJobResponse> {
  const res = await fetch(`${RELAYER_URL}/sweep/${jobId}`)
  if (!res.ok) {
    throw new Error(`Sweep job check failed: ${res.status}`)
  }
  return res.json()
}

export async function pollSweepJob(
  jobId: string,
  timeoutMs = 300_000,
  intervalMs = 2000,
): Promise<SweepJobResponse> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const data = await getSweepJob(jobId)
    if (data.status === "done") return data
    if (data.status === "failed") throw new Error(`Sweep job failed: ${data.error}`)
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error("Sweep job timed out")
}

// ── Stealth Sweep API ────────────────────────────────────────────────────────

export interface StealthSweepRequest {
  depositAddress: string
  /** CREATE2 deployment salt */
  create2Salt: string
  recipientHash: string
  refundAddress: string
  recipient: string
  ephemeralPubKey: string
  stealthTag: string
  /** Per-deposit salt (ECDH-derived) for stealth verification */
  salt: string
  nonce: string
  commitment?: string
  fromClaimable?: string
  untilClaimable?: string
  registryAddress?: string
  paylinkSecret?: string
  paylinkAmount?: string
  paylinkToken?: string
  paylinkType?: string
  senderHash?: string
  l1SenderAddress?: string
}

export async function postSweepStealth(body: StealthSweepRequest): Promise<SweepJobResponse> {
  const res = await fetch(`${RELAYER_URL}/sweep-stealth`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error((err as { error: string }).error ?? `Stealth sweep failed: ${res.status}`)
  }
  return res.json()
}

// ── Withdraw API ──────────────────────────────────────────────────────────────

export interface WithdrawRequest {
  blockNumber: number
  amount: string
  recipient: string // L1 0x address
}

export interface WithdrawJobResponse {
  jobId: string
  status: "pending" | "running" | "done" | "failed"
  result?: { recipient: string; amount: string; txHash: string }
  error?: string
}

export async function postWithdraw(body: WithdrawRequest): Promise<WithdrawJobResponse> {
  const res = await fetch(`${RELAYER_URL}/withdraw`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }))
    throw new Error((err as { error: string }).error ?? `Withdraw failed: ${res.status}`)
  }
  return res.json()
}

export async function getWithdrawJob(jobId: string): Promise<WithdrawJobResponse> {
  const res = await fetch(`${RELAYER_URL}/withdraw/${jobId}`)
  if (!res.ok) {
    throw new Error(`Withdraw job check failed: ${res.status}`)
  }
  return res.json()
}

export async function pollWithdrawJob(
  jobId: string,
  timeoutMs = 600_000,
  intervalMs = 3000,
): Promise<WithdrawJobResponse> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const data = await getWithdrawJob(jobId)
    if (data.status === "done") return data
    if (data.status === "failed") throw new Error(`Withdraw job failed: ${data.error}`)
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  throw new Error("Withdraw job timed out")
}
