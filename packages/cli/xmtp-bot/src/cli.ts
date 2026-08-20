#!/usr/bin/env -S node --import tsx
import { Command } from "commander"
import dotenv from "dotenv"
import { existsSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import {
  resolveConfig,
  fetchRollupIdFromNode,
  type ConfigOverrides,
  type ResolvedConfig,
  type XmtpEnv,
} from "./config.ts"
import { log } from "./log.ts"
import { runRegister } from "./commands/register.ts"
import { runSendPayment } from "./commands/sendPayment.ts"
import { runSendBadMetadata } from "./commands/sendBadMetadata.ts"
import { runListen } from "./commands/listen.ts"
import { runSendRequest } from "./commands/sendRequest.ts"
import { runListRequests } from "./commands/listRequests.ts"
import { runRegisterSandbox } from "./commands/registerSandbox.ts"
import { runClaimDeposit } from "./commands/claimDeposit.ts"
import { runBalance } from "./commands/balance.ts"
import { runHandshakeGenerate } from "./commands/handshakeGenerate.ts"
import { runHandshakeScan } from "./commands/handshakeScan.ts"

const __dirname = dirname(fileURLToPath(import.meta.url))
const repoRoot = resolve(__dirname, "../../../..")
const shellEnvKeys = new Set(Object.keys(process.env))

for (const path of [
  resolve(repoRoot, ".env"),
  resolve(repoRoot, "packages/mobile/wallet-mobile/.env"),
  resolve(repoRoot, "packages/wallet-web/.env"),
  resolve(repoRoot, "packages/wallet-web/.env.local"),
  resolve(process.cwd(), ".env"),
]) {
  if (!existsSync(path)) continue

  const parsed = dotenv.parse(readFileSync(path))
  for (const [key, value] of Object.entries(parsed)) {
    if (!shellEnvKeys.has(key)) process.env[key] = value
  }
}

interface GlobalOpts {
  tag?: string
  ensGatewayUrl?: string
  addressRegistryUrl?: string
  aztecNodeUrl?: string
  xmtpEnv?: XmtpEnv
  network?: string
  home?: string
}

async function buildConfig(
  program: Command,
  opts: { needsRollupId?: boolean } = {},
): Promise<{ tag: string; config: ResolvedConfig }> {
  const globals = program.optsWithGlobals<GlobalOpts>()
  const overrides: ConfigOverrides = {
    ensGatewayUrl: globals.ensGatewayUrl,
    addressRegistryUrl: globals.addressRegistryUrl,
    aztecNodeUrl: globals.aztecNodeUrl,
    xmtpEnv: globals.xmtpEnv,
    network: globals.network,
    home: globals.home,
  }
  const config = resolveConfig(overrides)
  // The rollupId is only needed by commands that resolve tags via ens-gateway or
  // touch contracts. The QR-handshake commands need neither, so they skip the
  // Aztec-node round-trip — keeping terminal handshake testing decoupled from a
  // running sandbox.
  if (!config.rollupId && (opts.needsRollupId ?? true)) {
    config.rollupId = await fetchRollupIdFromNode(config.aztecNodeUrl)
  }
  const tag = globals.tag ?? process.env.XMTP_BOT_TAG ?? "sandbox-bot"
  return { tag, config }
}

const program = new Command()
program
  .name("xmtp-bot")
  .description("zk.money XMTP test counterparty CLI")
  .option("--tag <name>", "persisted identity name (default: sandbox-bot)")
  .option("--ens-gateway-url <url>", "override ens-gateway URL")
  .option("--address-registry-url <url>", "override address-registry URL")
  .option("--aztec-node-url <url>", "override Aztec node URL")
  .option("--xmtp-env <env>", "XMTP environment: dev | production | local")
  .option("--network <name>", "network label (e.g. sandbox, testnet)")
  .option("--home <dir>", "override XMTP_BOT_HOME identity directory")

program
  .command("register")
  .description("Register this CLI identity with ens-gateway (owns XMTP binding)")
  .option("--fresh", "wipe existing identity before registering", false)
  .action(async (cmdOpts: { fresh: boolean }) => {
    const { tag, config } = await buildConfig(program)
    log.info("config resolved", { tag, ...config })
    await runRegister({ tag, fresh: cmdOpts.fresh, config })
  })

program
  .command("send-payment <recipient> <amount>")
  .description(
    "Send <amount> DAI (human-readable, e.g. 10) to <recipient> with verified XMTP metadata",
  )
  .action(async (recipient: string, amount: string) => {
    const { tag, config } = await buildConfig(program)
    await runSendPayment({ tag, recipient, amount, config })
  })

program
  .command("balance")
  .description("Print the bot's private DAI balance")
  .action(async () => {
    const { tag, config } = await buildConfig(program)
    await runBalance({ tag, config })
  })

program
  .command("send-bad-metadata <recipient> <amountAtomic>")
  .description("Send a hand-crafted (unverified) payment metadata message")
  .option("--token <address>", "token contract address (defaults to DAI fixture)")
  .action(async (recipient: string, amountAtomic: string, cmdOpts: { token?: string }) => {
    const { tag, config } = await buildConfig(program)
    await runSendBadMetadata({
      tag,
      recipient,
      amountAtomic,
      tokenAddress: cmdOpts.token,
      config,
    })
  })

program
  .command("listen")
  .description(
    "Run the full counterparty: receive pipeline (verified transfers, contacts, requests) " +
      "with auto-pay of capped requests",
  )
  .option(
    "--auto-pay-max <atomic>",
    "max atomic units auto-paid per incoming request (0 disables; default 1000 whole tokens)",
  )
  .action(async (cmdOpts: { autoPayMax?: string }) => {
    if (cmdOpts.autoPayMax !== undefined && !/^\d+$/.test(cmdOpts.autoPayMax)) {
      throw new Error(`--auto-pay-max must be a non-negative integer, got "${cmdOpts.autoPayMax}"`)
    }
    const { tag, config } = await buildConfig(program)
    await runListen({
      tag,
      config,
      autoPayMax: cmdOpts.autoPayMax === undefined ? undefined : BigInt(cmdOpts.autoPayMax),
    })
  })

program
  .command("send-request <recipient> <amount>")
  .description("Request <amount> DAI (human-readable) from <recipient> over XMTP")
  .option("--note <text>", "optional note shown with the request")
  .action(async (recipient: string, amount: string, cmdOpts: { note?: string }) => {
    const { tag, config } = await buildConfig(program)
    await runSendRequest({ tag, recipient, amount, note: cmdOpts.note, config })
  })

program
  .command("list-requests")
  .description(
    "List payment requests in the bot's local store (incoming rows require a prior `listen`)",
  )
  .option("--status <status>", "filter: pending | cancelled | declined | fulfilled")
  .option("--direction <dir>", "filter: incoming | outgoing")
  .action(async (cmdOpts: { status?: string; direction?: string }) => {
    const status = cmdOpts.status as "pending" | "cancelled" | "declined" | "fulfilled" | undefined
    const direction = cmdOpts.direction as "incoming" | "outgoing" | undefined
    if (
      status !== undefined &&
      !["pending", "cancelled", "declined", "fulfilled"].includes(status)
    ) {
      throw new Error(
        `--status must be pending|cancelled|declined|fulfilled, got "${cmdOpts.status}"`,
      )
    }
    if (direction !== undefined && !["incoming", "outgoing"].includes(direction)) {
      throw new Error(`--direction must be incoming|outgoing, got "${cmdOpts.direction}"`)
    }
    const { tag, config } = await buildConfig(program, { needsRollupId: false })
    await runListRequests({ tag, config, status, direction })
  })

program
  .command("claim-deposit <leafIndex> <amount> <messageSecret>")
  .description(
    "Record a portal deposit into the bot's PXE (pairs with backend's " +
      "`pnpm sandbox:fund-asserted <botL2> <amountWei>` — paste its DEPOSIT_PARAMS)",
  )
  .action(async (leafIndex: string, amount: string, messageSecret: string) => {
    const { tag, config } = await buildConfig(program)
    await runClaimDeposit({ tag, leafIndex, amount, messageSecret, config })
  })

program
  .command("register-sandbox")
  .description(
    "SANDBOX ONLY: claim this bot's tag in the oxide Registry via a real OxideAccount " +
      "(anvil dev keys) and publish its XMTP binding, so wallets can both verify the " +
      "bot's transfers and address it for requests/broadcasts",
  )
  .action(async () => {
    const { tag, config } = await buildConfig(program, { needsRollupId: false })
    await runRegisterSandbox({ tag, config })
  })

program
  .command("handshake-generate")
  .description(
    "Act as the QR-handshake sharer: build an inline-packet connect, render its " +
      "QR in the terminal, and wait for the scanner's connect-back",
  )
  .option("--no-wait", "mint + print the QR and exit immediately (don't wait for the connect-back)")
  .option("--no-qr", "print the link only (don't render the QR code)")
  .action(async (cmdOpts: { wait: boolean; qr: boolean }) => {
    const { tag, config } = await buildConfig(program, { needsRollupId: false })
    await runHandshakeGenerate({ tag, config, wait: cmdOpts.wait, qr: cmdOpts.qr })
  })

program
  .command("handshake-scan <link>")
  .description(
    "Act as the QR-handshake scanner: resolve a connect link from the app and send " +
      "the connect-back over XMTP (the sharer adds this bot and revokes its connect)",
  )
  .action(async (link: string) => {
    const { tag, config } = await buildConfig(program, { needsRollupId: false })
    await runHandshakeScan({ tag, config, link })
  })

program.parseAsync().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err)
  log.error(message)
  process.exitCode = 1
})
