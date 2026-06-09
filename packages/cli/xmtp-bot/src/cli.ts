#!/usr/bin/env -S node --import tsx
import { Command } from "commander"
import dotenv from "dotenv"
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
import { runBalance } from "./commands/balance.ts"
import { runHandshakeGenerate } from "./commands/handshakeGenerate.ts"
import { runHandshakeScan } from "./commands/handshakeScan.ts"

dotenv.config()

interface GlobalOpts {
  tag?: string
  ensGatewayUrl?: string
  addressRegistryUrl?: string
  aztecNodeUrl?: string
  xmtpEnv?: XmtpEnv
  network?: string
  home?: string
  paylinkStorageUrl?: string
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
    paylinkStorageUrl: globals.paylinkStorageUrl,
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
  .description("Obsidion XMTP test counterparty CLI")
  .option("--tag <name>", "persisted identity name (default: sandbox-bot)")
  .option("--ens-gateway-url <url>", "override ens-gateway URL")
  .option("--address-registry-url <url>", "override address-registry URL")
  .option("--aztec-node-url <url>", "override Aztec node URL")
  .option("--xmtp-env <env>", "XMTP environment: dev | production | local")
  .option("--network <name>", "network label (e.g. sandbox, testnet)")
  .option("--home <dir>", "override XMTP_BOT_HOME identity directory")
  .option("--paylink-storage-url <url>", "override paylink-storage URL (QR handshake connect store)")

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
    "Send <amount> USDC (human-readable, e.g. 10) to <recipient> with verified XMTP metadata",
  )
  .action(async (recipient: string, amount: string) => {
    const { tag, config } = await buildConfig(program)
    await runSendPayment({ tag, recipient, amount, config })
  })

program
  .command("balance")
  .description("Print the bot's private USDC balance")
  .action(async () => {
    const { tag, config } = await buildConfig(program)
    await runBalance({ tag, config })
  })

program
  .command("send-bad-metadata <recipient> <amountAtomic>")
  .description("Send a hand-crafted (unverified) payment metadata message")
  .option("--token <address>", "token contract address (defaults to USDC fixture)")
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
  .description("Subscribe to the XMTP inbox and print incoming messages")
  .action(async () => {
    const { tag, config } = await buildConfig(program)
    await runListen({ tag, config })
  })

program
  .command("handshake-generate")
  .description(
    "Act as the QR-handshake sharer: mint a connect, render its QR in the terminal, " +
      "and wait for the scanner's connect-back (revoking the connect on redeem)",
  )
  .option("--no-wait", "mint + print the QR and exit immediately (don't wait for the connect-back)")
  .option("--no-qr", "print the link only (don't render the QR code)")
  .option("--ttl <ms>", "connect TTL hint in milliseconds (server clamps to [1min, 7d])")
  .action(async (cmdOpts: { wait: boolean; qr: boolean; ttl?: string }) => {
    const { tag, config } = await buildConfig(program, { needsRollupId: false })
    const ttlMs = cmdOpts.ttl !== undefined ? Number(cmdOpts.ttl) : undefined
    if (ttlMs !== undefined && !Number.isFinite(ttlMs)) {
      throw new Error(`Invalid --ttl "${cmdOpts.ttl}" — expected a number of milliseconds`)
    }
    await runHandshakeGenerate({ tag, config, wait: cmdOpts.wait, qr: cmdOpts.qr, ttlMs })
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
