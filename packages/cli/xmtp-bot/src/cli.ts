#!/usr/bin/env -S node --import tsx
import { Command } from "commander"
import dotenv from "dotenv"
import { resolveConfig, type ConfigOverrides, type XmtpEnv } from "./config.ts"
import { log } from "./log.ts"
import { runRegister } from "./commands/register.ts"
import { runSendText } from "./commands/sendText.ts"
import { runSendPayment } from "./commands/sendPayment.ts"
import { runSendBadMetadata } from "./commands/sendBadMetadata.ts"
import { runListen } from "./commands/listen.ts"

dotenv.config()

interface GlobalOpts {
  tag?: string
  ensGatewayUrl?: string
  xmtpRegistryUrl?: string
  addressRegistryUrl?: string
  aztecNodeUrl?: string
  xmtpEnv?: XmtpEnv
  network?: string
  home?: string
}

function buildConfig(program: Command): { tag: string; config: ReturnType<typeof resolveConfig> } {
  const globals = program.optsWithGlobals<GlobalOpts>()
  const overrides: ConfigOverrides = {
    ensGatewayUrl: globals.ensGatewayUrl,
    xmtpRegistryUrl: globals.xmtpRegistryUrl,
    addressRegistryUrl: globals.addressRegistryUrl,
    aztecNodeUrl: globals.aztecNodeUrl,
    xmtpEnv: globals.xmtpEnv,
    network: globals.network,
    home: globals.home,
  }
  const config = resolveConfig(overrides)
  const tag = globals.tag ?? process.env.XMTP_BOT_TAG ?? "sandbox-bot"
  return { tag, config }
}

const program = new Command()
program
  .name("xmtp-bot")
  .description("Obsidion XMTP test counterparty CLI")
  .option("--tag <name>", "persisted identity name (default: sandbox-bot)")
  .option("--ens-gateway-url <url>", "override ens-gateway URL")
  .option("--xmtp-registry-url <url>", "override xmtp-registry URL")
  .option("--address-registry-url <url>", "override address-registry URL")
  .option("--aztec-node-url <url>", "override Aztec node URL")
  .option("--xmtp-env <env>", "XMTP environment: dev | production | local")
  .option("--network <name>", "network label (e.g. sandbox, testnet)")
  .option("--home <dir>", "override XMTP_BOT_HOME identity directory")

program
  .command("register")
  .description("Register this CLI identity with ens-gateway and xmtp-registry")
  .option("--fresh", "wipe existing identity before registering", false)
  .action(async (cmdOpts: { fresh: boolean }) => {
    const { tag, config } = buildConfig(program)
    log.info("config resolved", { tag, ...config })
    await runRegister({ tag, fresh: cmdOpts.fresh, config })
  })

program
  .command("send-text <recipient> <message>")
  .description("Send a plain-text XMTP DM to <recipient> (tag)")
  .action(async (recipient: string, message: string) => {
    const { tag, config } = buildConfig(program)
    await runSendText({ tag, recipient, message, config })
  })

program
  .command("send-payment <recipient> <amountAtomic>")
  .description("Perform a real sandbox transfer to <recipient> and send verified XMTP metadata")
  .option("--token <address>", "token contract address (defaults to USDC fixture)")
  .action(async (recipient: string, amountAtomic: string, cmdOpts: { token?: string }) => {
    const { tag, config } = buildConfig(program)
    await runSendPayment({
      tag,
      recipient,
      amountAtomic,
      tokenAddress: cmdOpts.token,
      config,
    })
  })

program
  .command("send-bad-metadata <recipient> <amountAtomic>")
  .description("Send a hand-crafted (unverified) payment metadata message")
  .option("--token <address>", "token contract address (defaults to USDC fixture)")
  .action(async (recipient: string, amountAtomic: string, cmdOpts: { token?: string }) => {
    const { tag, config } = buildConfig(program)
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
    const { tag, config } = buildConfig(program)
    await runListen({ tag, config })
  })

program.parseAsync().catch((err: unknown) => {
  const message = err instanceof Error ? err.message : String(err)
  log.error(message)
  process.exitCode = 1
})
