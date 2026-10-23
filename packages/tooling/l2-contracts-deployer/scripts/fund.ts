/**
 * CLI for the FPC fund run at src/fund.ts: top up the FPCs of one network + registry slot without
 * walking the deploy graph.
 *
 * Usage:
 *   pnpm run:fund -n testnet                                   # the slot's own FPCs, deploy-sized floats
 *   pnpm run:fund -n testnet --recipient 0x1e19... --amount 50  # one named FPC
 *
 * Options:
 *   -n, --network         Target network: sandbox, testnet, mainnet (default: sandbox)
 *   --version             Version slot (default: CONTRACT_SERVICE_VERSION, the slot clients read)
 *   --recipient           FPC address to fund instead of the slot's own; repeatable
 *   --amount              Fee juice to bridge per target, in whole units (default per FPC)
 *   --threshold           Balance, in whole units, under which a target is topped up (default per FPC)
 *   --nodeUrl             Aztec node URL (default per network)
 *   --l1RpcUrl            L1 RPC URL for fee bridging
 *   --l1ChainId           L1 chain ID (default per network)
 *   --adminSecretKey      Admin account secret key (hex; default: ADMIN_SECRET_KEY env)
 *   --dryRun              Print the resolved params and exit — bridges and sends nothing
 *   -h, --help            Show help
 *
 * Environment Variables:
 *   ADMIN_SECRET_KEY        Secret key for the admin account (sends the claims)
 *   L1_PRIVATE_KEY          L1 funder key (testnet/mainnet bridging); must hold the fee-juice asset
 *   FPC_PASSWORD            PasswordFPC password (testnet/mainnet): derives its address and pays the claims
 *   OXIDE_MANIFEST_URL      Oxide deployment manifest, for the slot's ClaimFPC pin (not needed with --recipient)
 *   OXIDE_PORTAL            Portal of the manifest entry to pin
 *   L1_RPC_URL_TESTNET      Testnet L1 RPC URL (falls back to public Sepolia)
 *   FPC_FEE_JUICE_AMOUNT    Default float (wei) for sponsorFPC/passwordFPC and named recipients
 *   FPC_MIN_BALANCE         Default threshold (wei) for the same
 */

import { parseArgs } from "node:util"
import { Fr } from "@aztec/aztec.js/fields"
import { fundFpcs } from "../src/fund.js"
import { Network, CONTRACT_SERVICE_VERSION } from "@obsidion/core/constants"

const { values } = parseArgs({
  options: {
    network: { type: "string", short: "n", default: Network.SANDBOX },
    version: { type: "string" },
    recipient: { type: "string", multiple: true },
    amount: { type: "string" },
    threshold: { type: "string" },
    nodeUrl: { type: "string" },
    l1RpcUrl: { type: "string" },
    l1ChainId: { type: "string" },
    adminSecretKey: { type: "string" },
    dryRun: { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
  strict: true,
  allowPositionals: false,
})

if (values.help) {
  console.log(`
Fund the FPCs of a registry slot (idempotent on each FPC's balance — see src/fund.ts)

Usage:
  pnpm run:fund [options]

Options:
  -n, --network <network>     Target network: sandbox, testnet, mainnet (default: sandbox)
  --version <version>         Version slot (default: CONTRACT_SERVICE_VERSION)
  --recipient <address>       FPC to fund instead of the slot's own; repeatable
  --amount <fee juice>        Whole units bridged per target (default per FPC)
  --threshold <fee juice>     Whole units under which a target is topped up (default per FPC)
  --nodeUrl <url>             Aztec node URL (default per network)
  --l1RpcUrl <url>            L1 RPC URL for fee bridging
  --l1ChainId <id>            L1 chain ID (default per network)
  --adminSecretKey <key>      Admin account secret key (hex)
  --dryRun                    Print the resolved params and exit — bridges and sends nothing
  -h, --help                  Show this help message

Without --recipient the slot's PasswordFPC, ClaimFPC and (off mainnet) SponsorFPC are kept at the
floats the deploy bridges. The PasswordFPC refuels itself; the rest pay their claims through it.
`)
  process.exit(0)
}

if (!values.version) {
  values.version = CONTRACT_SERVICE_VERSION
}

const network = values.network as Network
if (![Network.SANDBOX, Network.TESTNET, Network.MAINNET].includes(network)) {
  console.error(`Error: Invalid network "${network}". Must be sandbox, testnet, or mainnet`)
  process.exit(1)
}

/** Whole fee-juice units on the command line; wei everywhere else. */
function feeJuice(flag: string, raw: string | undefined): bigint | undefined {
  if (raw === undefined) return undefined
  if (!/^[0-9]+$/.test(raw)) {
    console.error(`Error: --${flag} must be a whole number of fee juice, got "${raw}"`)
    process.exit(1)
  }
  return BigInt(raw) * 10n ** 18n
}

const amount = feeJuice("amount", values.amount)
const threshold = feeJuice("threshold", values.threshold)

async function main() {
  if (values.dryRun) {
    console.log("=".repeat(60))
    console.log("DRY RUN — nothing will be bridged or sent.")
    console.log("=".repeat(60))
    console.log(
      JSON.stringify(
        {
          network,
          version: values.version,
          recipients: values.recipient,
          amount: amount?.toString(),
          threshold: threshold?.toString(),
          nodeUrl: values.nodeUrl,
          l1RpcUrl: values.l1RpcUrl,
          l1ChainId: values.l1ChainId,
          // Secrets intentionally redacted.
          adminSecretKey: values.adminSecretKey ? "<set>" : undefined,
        },
        null,
        2,
      ),
    )
    process.exit(0)
  }

  try {
    await fundFpcs({
      network,
      version: String(values.version),
      recipients: values.recipient,
      amount,
      threshold,
      nodeUrl: values.nodeUrl,
      l1RpcUrl: values.l1RpcUrl,
      l1ChainId: values.l1ChainId ? parseInt(values.l1ChainId, 10) : undefined,
      adminSecretKey: values.adminSecretKey ? Fr.fromString(values.adminSecretKey) : undefined,
    })
    console.log("\n✅ FPCs funded")
  } catch (error) {
    console.error("\n❌ Funding failed:", error)
    process.exit(1)
  }
}

main()
