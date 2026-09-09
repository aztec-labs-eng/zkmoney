import { GMAIL_READONLY_SCOPE, type InvoiceScannerConfig } from "../../src/config.js"
import { loadScanConfig } from "../../src/scan/config.js"

/** One config literal for the suites; each spreads its own overrides on top. */
export function testConfig(over: Partial<InvoiceScannerConfig> = {}): InvoiceScannerConfig {
  return {
    port: 0,
    walletOrigin: "https://wallet.zk.money",
    bridge: null,
    IS_TEST_MODE: true,
    freeze: false,
    google: {
      clientId: "client-id.apps.googleusercontent.com",
      clientSecret: "client-secret",
      redirectUri: "https://scanner.test/auth/google/callback",
      scopes: [GMAIL_READONLY_SCOPE],
    },
    mailbox: { tenant: "acme", address: "payables@acme.test" },
    scan: loadScanConfig({}),
    proverUrl: "https://prover.test",
    proverAuthToken: null,
    l2NodeUrl: null,
    tokenEncryptionKey: Buffer.alloc(32, 0x11),
    oauthStateSecret: "state-secret",
    adminToken: "admin-token",
    ...over,
  }
}
