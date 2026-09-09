import { afterEach, describe, expect, it } from "vitest"

import { GMAIL_READONLY_SCOPE, INSECURE_TEST_ENCRYPTION_KEY, loadConfig } from "../src/config.js"

const REQUIRED = {
  INVOICE_SCANNER_GOOGLE_CLIENT_ID: "client-id",
  INVOICE_SCANNER_GOOGLE_CLIENT_SECRET: "client-secret",
  INVOICE_SCANNER_GOOGLE_REDIRECT_URI: "https://scanner.test/auth/google/callback",
  INVOICE_SCANNER_MAILBOX: "payables@acme.test",
  INVOICE_SCANNER_PROVER_URL: "https://prover.test",
  INVOICE_SCANNER_WALLET_ORIGIN: "https://wallet.zk.money",
  INVOICE_SCANNER_TOKEN_ENCRYPTION_KEY: Buffer.alloc(32, 0x22).toString("base64"),
  INVOICE_SCANNER_OAUTH_STATE_SECRET: "state-secret",
  INVOICE_SCANNER_ADMIN_TOKEN: "admin-token",
}

function env(over: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  return { ...REQUIRED, ...over }
}

afterEach(() => {
  delete process.env.OBSIDION_TIER
})

describe("loadConfig", () => {
  it("asks for gmail.readonly and nothing else", () => {
    expect(loadConfig(env()).google.scopes).toEqual([GMAIL_READONLY_SCOPE])
  })

  it("defaults the tenant, and takes cadence and query from the scan lane's own config", () => {
    const config = loadConfig(env())
    expect(config.mailbox.tenant).toBe("default")
    expect(config.scan.intervalMs).toBe(300_000)
    expect(config.scan.query).toContain("newer_than:")
    expect(loadConfig(env({ SCAN_QUERY: "label:ap" })).scan.query).toBe("label:ap")
  })

  it("refuses to boot without the Google client", () => {
    expect(() => loadConfig(env({ INVOICE_SCANNER_GOOGLE_CLIENT_SECRET: undefined }))).toThrow(
      /INVOICE_SCANNER_GOOGLE_CLIENT_SECRET is required/,
    )
  })

  it("refuses a redirect URI that is not a URL", () => {
    expect(() => loadConfig(env({ INVOICE_SCANNER_GOOGLE_REDIRECT_URI: "/callback" }))).toThrow(
      /must be an absolute URL/,
    )
  })

  it("takes the at-rest key as hex or base64, and refuses a short one", () => {
    const hex = loadConfig(env({ INVOICE_SCANNER_TOKEN_ENCRYPTION_KEY: "aa".repeat(32) }))
    expect(hex.tokenEncryptionKey).toEqual(Buffer.alloc(32, 0xaa))
    expect(loadConfig(env()).tokenEncryptionKey.length).toBe(32)
    expect(() => loadConfig(env({ INVOICE_SCANNER_TOKEN_ENCRYPTION_KEY: "c2hvcnQ=" }))).toThrow(
      /must decode to 32 bytes/,
    )
  })

  it("requires the at-rest key outside test mode, and substitutes a known one inside it", () => {
    expect(() => loadConfig(env({ INVOICE_SCANNER_TOKEN_ENCRYPTION_KEY: undefined }))).toThrow(
      /TOKEN_ENCRYPTION_KEY is required/,
    )
    const testMode = loadConfig(
      env({ INVOICE_SCANNER_TOKEN_ENCRYPTION_KEY: undefined, IS_TEST_MODE: "true" }),
    )
    expect(testMode.tokenEncryptionKey).toEqual(INSECURE_TEST_ENCRYPTION_KEY)
  })

  it("requires the admin token outside test mode", () => {
    expect(() => loadConfig(env({ INVOICE_SCANNER_ADMIN_TOKEN: undefined }))).toThrow(
      /INVOICE_SCANNER_ADMIN_TOKEN is required/,
    )
  })

  it("refuses IS_TEST_MODE on a deployed tier unless overridden", () => {
    expect(() => loadConfig(env({ IS_TEST_MODE: "true", OBSIDION_TIER: "prod" }))).toThrow(
      /refusing IS_TEST_MODE=true on OBSIDION_TIER=prod/,
    )
    expect(
      loadConfig(env({ IS_TEST_MODE: "true", OBSIDION_TIER: "prod", ALLOW_TEST_MODE: "true" }))
        .IS_TEST_MODE,
    ).toBe(true)
  })
})
