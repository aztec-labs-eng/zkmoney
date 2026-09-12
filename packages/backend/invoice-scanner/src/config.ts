/**
 * invoice-scanner configuration.
 *
 * All env: there is no chain-bound half to resolve from a config profile. Secrets (the Google
 * client secret, the refresh-token encryption key, the admin token) arrive the way every backend
 * service gets them — SSM SecureStrings loaded into process.env at boot, plain env locally.
 */

import { BRIDGE_BASE_URL } from "./pay/bridgeApi.js"
import { loadScanConfig, type ScanConfig } from "./scan/config.js"

export type { ScanConfig }

/**
 * The one scope this service asks for. RESTRICTED under Google's API user-data policy: public
 * distribution needs verification plus an annual CASA assessment, a Workspace-internal deployment
 * needs neither (README, "Scope and verification").
 */
export const GMAIL_READONLY_SCOPE = "https://www.googleapis.com/auth/gmail.readonly"

/** No SERVICE_PORTS entry yet; add one there when this service gets a deployed tier. */
const DEFAULT_PORT = 8065

/** IS_TEST_MODE stand-in for the at-rest key, so a local run needs no key material. Never a secret. */
export const INSECURE_TEST_ENCRYPTION_KEY = Buffer.alloc(32, 0x7a)

/**
 * How old a Bridge transfer may be when a claim is built against it.
 *
 * Bridge fixes the exchange rate when the transfer is created and pads the source amount by about a
 * percent to absorb rate movement. Past that padding the deposit no longer covers the invoiced
 * figure and Bridge parks the transfer as `underfunded`, which costs a second transfer to clear. So
 * a claim older than this window is refused and a fresh transfer created instead.
 */
export const DEFAULT_TRANSFER_FRESHNESS_SECONDS = 15 * 60

export interface GoogleOAuthConfig {
  clientId: string
  clientSecret: string
  /** Must match a redirect URI registered on the OAuth client byte for byte. */
  redirectUri: string
  scopes: readonly string[]
}

export interface MailboxConfig {
  /** Key every token row, scan cursor and digest is filed under. One customer, one tenant. */
  tenant: string
  /** The accounts-payable address this tenant connects; sent as `login_hint` at consent. */
  address: string
}

export interface InvoiceScannerConfig {
  port: number
  /** Opens the admin gate and accepts the fixed dev encryption key (local harness / CI). */
  IS_TEST_MODE: boolean
  /** Kill-switch: mutating handlers 503 and no scan pass starts. */
  freeze: boolean
  google: GoogleOAuthConfig
  mailbox: MailboxConfig
  /** The scan lane's own config, read here so one boot resolves the whole service. */
  scan: ScanConfig
  /** Prover service the wallet proves a payment against. This service only points at it. */
  proverUrl: string
  /** Bearer the prover's cost gate wants. Null authenticates against a prover in test mode only. */
  proverAuthToken: string | null
  /**
   * The L2 node an exact-output router would price against. Nothing here builds one, so its only
   * effect is to withhold the fixed-rate quoter: a made-up number offered against a live pool is
   * worse than a refusal.
   */
  l2NodeUrl: string | null
  /** Origin the wallet serves paylinks from. Every claim link is pinned to it. */
  walletOrigin: string
  /** Absent means no bank payouts: a reply carrying an IBAN is refused rather than half-handled. */
  bridge: BridgeConfig | null
  /** Absent means no depositor: paying to a wallet answers 503. Sandbox only (`src/chain`). */
  sandboxDepositor?: SandboxDepositorConfig | null
  /**
   * The L1 exact-output escrow factory, for a funding token that is not the transfer's source token.
   * Absent (the sandbox, which has no Uniswap) means such a transfer is refused, never approximated.
   */
  settlementEscrow?: SettlementEscrowConfig | null
  /** AES-256-GCM key for refresh tokens at rest, 32 bytes. */
  tokenEncryptionKey: Buffer
  /** HMAC key over the OAuth `state` and its PKCE cookie. */
  oauthStateSecret: string
  /** Bearer token an operator presents to start, inspect or revoke a connection. */
  adminToken: string
}

function requireEnv(env: NodeJS.ProcessEnv, name: string): string {
  const v = env[name]?.trim()
  if (!v) throw new Error(`${name} is required`)
  return v
}

function parseIntEnv(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name]?.trim()
  if (!raw) return fallback
  const v = parseInt(raw, 10)
  if (!Number.isFinite(v) || v <= 0)
    throw new Error(`${name} must be a positive integer (got "${raw}")`)
  return v
}

/** Bridge, for paying a supplier's bank instead of their wallet. All or nothing: a half-set key
 *  would fail at the moment a payout was already expected. */
export interface BridgeConfig {
  apiKey: string
  /** Our own Bridge customer id. Suppliers are third parties and have none. */
  customerId: string
  baseUrl: string
  /** PEM the webhook signature verifies against. */
  webhookPublicKey: string
  /** The chain and stablecoin the escrow settles in, which is what funds a transfer. */
  source: { chain: string; currency: string }
  /** Let a near miss on the account holder name through unattended. Off unless deliberately set. */
  acceptCloseMatch: boolean
  /** How long a pay request waits for Bridge's holder check to leave `pending`. */
  holderVerificationWaitMs: number
  /** Pay on a holder check still pending. Off unless deliberately set. */
  acceptPending: boolean
  /** Print every Bridge request and answer. Off unless deliberately set. */
  logRequests: boolean
  /** How old a transfer may be when a claim is built against it. */
  transferFreshnessSeconds: number
}

function loadBridgeConfig(env: NodeJS.ProcessEnv): BridgeConfig | null {
  const apiKey = env.INVOICE_SCANNER_BRIDGE_API_KEY?.trim()
  if (!apiKey) return null
  return {
    apiKey,
    customerId: requireEnv(env, "INVOICE_SCANNER_BRIDGE_CUSTOMER_ID"),
    baseUrl: env.INVOICE_SCANNER_BRIDGE_BASE_URL?.trim() || BRIDGE_BASE_URL,
    webhookPublicKey: requireEnv(env, "INVOICE_SCANNER_BRIDGE_WEBHOOK_PUBLIC_KEY").replace(
      /\\n/g,
      "\n",
    ),
    source: {
      chain: env.INVOICE_SCANNER_BRIDGE_SOURCE_CHAIN?.trim() || "ethereum",
      currency: env.INVOICE_SCANNER_BRIDGE_SOURCE_CURRENCY?.trim() || "usdc",
    },
    acceptCloseMatch: env.INVOICE_SCANNER_BRIDGE_ACCEPT_CLOSE_MATCH === "true",
    holderVerificationWaitMs: Number(env.INVOICE_SCANNER_BRIDGE_HOLDER_WAIT_MS?.trim() || 20_000),
    acceptPending: env.INVOICE_SCANNER_BRIDGE_ACCEPT_PENDING === "true",
    logRequests: env.INVOICE_SCANNER_BRIDGE_LOG_REQUESTS === "true",
    transferFreshnessSeconds: parseIntEnv(
      env,
      "INVOICE_SCANNER_BRIDGE_TRANSFER_FRESHNESS_SECONDS",
      DEFAULT_TRANSFER_FRESHNESS_SECONDS,
    ),
  }
}

/**
 * The escrow depositor on a local Aztec sandbox. It reads the served sandbox config profile for
 * the node, the contracts and the oxide manifest, and funds every escrow from one Schnorr account.
 * Test mode only: the default key is published, and the fee payer is the drainable SponsorFPC.
 */
export interface SandboxDepositorConfig {
  profileUrl: string
  /** Fr hex. The account derives from it exactly as the deploy admin does from its own secret. */
  secretKey: string
  /** PXE store and parked funding deposits, relative to the working directory. */
  dataDirectory: string
  /**
   * What the sandbox token stands for on L1, in Bridge's names. The funding leg pays a transfer only
   * when the transfer's source is this; the sandbox has one token, so it is a declaration, not a read.
   */
  standsFor: { chain: string; currency: string }
  /** Prove every deposit client-side even when the node does not require proofs. */
  proveDeposits: boolean
  /**
   * Pay through the deployment's ClaimFPC rather than from this account's own fee juice.
   *
   * On by default: the sponsored rail is the one the wallet uses, so it is the one worth exercising.
   * A profile carrying no ClaimFPC falls back to self-paid, loudly.
   */
  sponsored: boolean
}

export interface SettlementEscrowConfig {
  /** `SettlementEscrowFactory` on L1, as `DeploySettlementEscrowFactory.s.sol` printed it. */
  factory: string
  l1RpcUrl: string
}

function loadSettlementEscrowConfig(env: NodeJS.ProcessEnv): SettlementEscrowConfig | null {
  const factory = env.INVOICE_SCANNER_SETTLEMENT_ESCROW_FACTORY?.trim()
  if (!factory) return null
  if (!/^0x[0-9a-fA-F]{40}$/.test(factory)) {
    throw new Error("INVOICE_SCANNER_SETTLEMENT_ESCROW_FACTORY must be a 20-byte hex address")
  }
  return { factory, l1RpcUrl: requireUrl(env, "INVOICE_SCANNER_L1_RPC_URL") }
}

/** Sandbox stand-in for the depositor key. Never a secret; the chain it funds is thrown away. */
export const INSECURE_SANDBOX_DEPOSITOR_SECRET_KEY =
  "0x0000000000000000000000000000000000000000000000000000000000d1d1d1"

function loadSandboxDepositorConfig(
  env: NodeJS.ProcessEnv,
  isTestMode: boolean,
): SandboxDepositorConfig | null {
  if (env.INVOICE_SCANNER_SANDBOX_DEPOSITOR !== "1") return null
  if (!isTestMode) {
    throw new Error(
      "INVOICE_SCANNER_SANDBOX_DEPOSITOR=1 needs IS_TEST_MODE=true — it funds escrows from a " +
        "published key through the drainable SponsorFPC",
    )
  }
  const [chain, currency] = (env.INVOICE_SCANNER_DEPOSITOR_STANDS_FOR?.trim() || "ethereum/usdc")
    .toLowerCase()
    .split("/")
  if (!chain || !currency) {
    throw new Error(
      "INVOICE_SCANNER_DEPOSITOR_STANDS_FOR must be <chain>/<currency>, e.g. ethereum/usdc",
    )
  }
  return {
    profileUrl: requireUrl(env, "INVOICE_SCANNER_CONFIG_PROFILE_URL"),
    secretKey:
      env.INVOICE_SCANNER_DEPOSITOR_SECRET_KEY?.trim() || INSECURE_SANDBOX_DEPOSITOR_SECRET_KEY,
    dataDirectory: env.INVOICE_SCANNER_DEPOSITOR_DATA_DIR?.trim() || "pxe-sandbox-depositor",
    standsFor: { chain, currency },
    proveDeposits: env.INVOICE_SCANNER_DEPOSITOR_PROVE === "1",
    sponsored: env.INVOICE_SCANNER_DEPOSITOR_SPONSORED !== "0",
  }
}

function requireUrl(env: NodeJS.ProcessEnv, name: string): string {
  const raw = requireEnv(env, name)
  try {
    new URL(raw)
  } catch {
    throw new Error(`${name} must be an absolute URL`)
  }
  return raw
}

/** 32 bytes as hex or base64. Anything else is refused rather than stretched into a key. */
function parseEncryptionKey(raw: string | undefined, isTestMode: boolean): Buffer {
  const trimmed = raw?.trim()
  if (!trimmed) {
    if (isTestMode) return INSECURE_TEST_ENCRYPTION_KEY
    throw new Error(
      "INVOICE_SCANNER_TOKEN_ENCRYPTION_KEY is required — refresh tokens are encrypted at rest. " +
        "Generate: openssl rand -base64 32",
    )
  }
  const key = /^[0-9a-fA-F]{64}$/.test(trimmed)
    ? Buffer.from(trimmed, "hex")
    : Buffer.from(trimmed, "base64")
  if (key.length !== 32) {
    throw new Error(
      `INVOICE_SCANNER_TOKEN_ENCRYPTION_KEY must decode to 32 bytes (got ${key.length}) — hex or base64`,
    )
  }
  return key
}

/**
 * IS_TEST_MODE makes the admin gate a pass-through and accepts a published encryption key, so on a
 * deployed tier it is an auth bypass over a mailbox credential. Fail closed: allowed only with
 * OBSIDION_TIER unset and NODE_ENV unset/test/development, unless ALLOW_TEST_MODE=true says
 * otherwise.
 */
function assertTestModeAllowed(env: NodeJS.ProcessEnv, isTestMode: boolean): void {
  if (!isTestMode || env.ALLOW_TEST_MODE === "true") return
  const nodeEnv = env.NODE_ENV
  const deployed =
    !!env.OBSIDION_TIER || (!!nodeEnv && nodeEnv !== "test" && nodeEnv !== "development")
  if (deployed) {
    const reason = env.OBSIDION_TIER ? `OBSIDION_TIER=${env.OBSIDION_TIER}` : `NODE_ENV=${nodeEnv}`
    throw new Error(
      `refusing IS_TEST_MODE=true on ${reason} — it opens the admin gate and accepts a known-value ` +
        `token encryption key; set ALLOW_TEST_MODE=true for a deliberate override`,
    )
  }
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): InvoiceScannerConfig {
  const IS_TEST_MODE = env.IS_TEST_MODE === "true"
  assertTestModeAllowed(env, IS_TEST_MODE)

  return {
    port: parseIntEnv(env, "PORT", DEFAULT_PORT),
    IS_TEST_MODE,
    freeze: env.FREEZE === "true",
    google: {
      clientId: requireEnv(env, "INVOICE_SCANNER_GOOGLE_CLIENT_ID"),
      clientSecret: requireEnv(env, "INVOICE_SCANNER_GOOGLE_CLIENT_SECRET"),
      redirectUri: requireUrl(env, "INVOICE_SCANNER_GOOGLE_REDIRECT_URI"),
      scopes: [GMAIL_READONLY_SCOPE],
    },
    mailbox: {
      tenant: env.INVOICE_SCANNER_TENANT?.trim() || "default",
      address: requireEnv(env, "INVOICE_SCANNER_MAILBOX"),
    },
    scan: loadScanConfig(env),
    proverUrl: requireUrl(env, "INVOICE_SCANNER_PROVER_URL"),
    proverAuthToken: env.INVOICE_SCANNER_PROVER_TOKEN?.trim() || null,
    l2NodeUrl: env.INVOICE_SCANNER_L2_NODE_URL?.trim() || null,
    walletOrigin: new URL(requireUrl(env, "INVOICE_SCANNER_WALLET_ORIGIN")).origin,
    bridge: loadBridgeConfig(env),
    sandboxDepositor: loadSandboxDepositorConfig(env, IS_TEST_MODE),
    settlementEscrow: loadSettlementEscrowConfig(env),
    tokenEncryptionKey: parseEncryptionKey(env.INVOICE_SCANNER_TOKEN_ENCRYPTION_KEY, IS_TEST_MODE),
    // No default: a shared constant would be no secret, and a per-process random one would
    // invalidate every in-flight consent redirect on restart and across replicas.
    oauthStateSecret: IS_TEST_MODE
      ? (env.INVOICE_SCANNER_OAUTH_STATE_SECRET?.trim() ?? "") || "insecure-test-state-secret"
      : requireEnv(env, "INVOICE_SCANNER_OAUTH_STATE_SECRET"),
    adminToken: IS_TEST_MODE
      ? env.INVOICE_SCANNER_ADMIN_TOKEN?.trim() ?? ""
      : requireEnv(env, "INVOICE_SCANNER_ADMIN_TOKEN"),
  }
}
