/**
 * Runs an account without a zk.money name through the plugin on zk.money's testnet: a keystore
 * account, paid for by Aztec's SponsoredFPC, shields TST to its own deposit address, waits for the
 * relayer's sweep, then unshields to L1. The test plays the wallet: it signs the L1 transfer with
 * the key in `KOHAKU_SEPOLIA_KEY_FILE` and sends the proven unshield through the broadcaster.
 *
 * The mnemonic, the plugin's storage and the progress persist under `KOHAKU_TESTNET_STATE`, so a
 * rerun resumes where the last one stopped. Run with `pnpm test:live live/testnet.live.test.ts`.
 */
import { MnemonicKeystore, type Host } from "@kohaku-eth/plugins"
import { viem } from "@kohaku-eth/provider/viem"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { createPublicClient, createWalletClient, erc20Abi, http, type Address } from "viem"
import { english, generateMnemonic, generatePrivateKey, privateKeyToAccount } from "viem/accounts"
import { sepolia } from "viem/chains"
import { describe, expect, it } from "vitest"
import {
  createZkMoneyBroadcaster,
  createZkMoneyPlugin,
  keystoreAccount,
  schnorrKeystoreAccount,
  sponsoredFpcSponsorship,
  type ZkMoneyPluginParams,
} from "../src"
import { MeteredStorage, urlOf } from "../test/support"

const PROFILE =
  process.env.ZKMONEY_PROFILE_URL ?? "https://cdn.staging.zk.money/profiles/v6/current.json"
const NODE = process.env.AZTEC_NODE_URL ?? "https://testnet-v6.rpc2.aztec-labs.com"
const RPC = process.env.SEPOLIA_RPC_URL ?? "https://ethereum-sepolia-rpc.publicnode.com"
const KEY_FILE =
  process.env.KOHAKU_SEPOLIA_KEY_FILE ?? join(homedir(), ".capy/work/kohaku-spike/sepolia.key")
/** `schnorr` runs a Schnorr account instead of a zk.money account; both come from the keystore. */
const ACCOUNT = process.env.KOHAKU_TESTNET_ACCOUNT ?? "zkmoney"
/** Where a private transfer goes, when set: an Aztec address or a zk.money name. */
const TRANSFER_TO = process.env.KOHAKU_TESTNET_TRANSFER_TO
const STATE =
  process.env.KOHAKU_TESTNET_STATE ??
  join(homedir(), `.capy/work/kohaku-spike/testnet${ACCOUNT === "zkmoney" ? "" : `-${ACCOUNT}`}`)
const TST = "0x6b9ef1a089feeff90695ac7cf19be39f4b8a0334" as Address

/** The plugin's storage, kept on disk between runs. */
class DiskStorage extends MeteredStorage {
  constructor(private readonly file: string) {
    super()
    if (existsSync(file)) {
      for (const [key, value] of Object.entries(JSON.parse(readFileSync(file, "utf8"))))
        this.data.set(key, value as string)
    }
  }

  save() {
    writeFileSync(this.file, JSON.stringify(Object.fromEntries(this.data)))
  }
}

interface Progress {
  depositAddress?: Address
  balanceBefore?: string
  shieldTx?: string
  unshieldTx?: string
  transferTx?: string
  /** A fresh L1 address per unshield, so another release to the same address cannot pass for it. */
  unshieldRecipient?: Address
  timings: Record<string, number>
  /** Requests that bypassed the host, by phase and host name. */
  leaks?: Record<string, Record<string, number>>
}

const hostOf = (input: string) => {
  try {
    return new URL(input).host
  } catch {
    return input.slice(0, 40)
  }
}

const tally = (urls: string[]) =>
  urls.reduce<Record<string, number>>(
    (n, url) => ({ ...n, [hostOf(url)]: (n[hostOf(url)] ?? 0) + 1 }),
    {},
  )

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

/** Polls `read` until `done`; a failed read (an RPC timeout) is retried at the next poll. */
async function until<T>(read: () => Promise<T>, done: (value: T) => boolean, minutes: number) {
  const deadline = Date.now() + minutes * 60_000
  for (;;) {
    const value = await read().catch((e: Error) => e)
    if (!(value instanceof Error) && done(value)) return value
    if (Date.now() > deadline)
      throw new Error(`gave up after ${minutes} minutes at ${String(value)}`)
    await sleep(30_000)
  }
}

describe("zk.money Kohaku plugin on testnet, without a name", () => {
  it(
    "shields to its own deposit address and unshields to L1",
    async () => {
      mkdirSync(STATE, { recursive: true, mode: 0o700 })
      const mnemonicFile = join(STATE, "mnemonic")
      if (!existsSync(mnemonicFile))
        writeFileSync(mnemonicFile, generateMnemonic(english), { mode: 0o600 })
      const progressFile = join(STATE, "progress.json")
      const progress: Progress = existsSync(progressFile)
        ? JSON.parse(readFileSync(progressFile, "utf8"))
        : { timings: {} }
      const storage = new DiskStorage(join(STATE, "storage.json"))
      const save = () => writeFileSync(progressFile, JSON.stringify(progress, null, 2))

      const realFetch = globalThis.fetch
      const hostCalls: string[] = []
      const leaks: string[] = []
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        leaks.push(urlOf(input))
        return realFetch(input, init)
      }) as typeof fetch
      const l1 = createPublicClient({
        chain: sepolia,
        transport: http(RPC, { fetchFn: realFetch }),
      })
      const payer = createWalletClient({
        account: privateKeyToAccount(readFileSync(KEY_FILE, "utf8").trim() as `0x${string}`),
        chain: sepolia,
        transport: http(RPC, { fetchFn: realFetch }),
      })
      const host: Host = {
        network: {
          fetch: (input, init) => {
            hostCalls.push(urlOf(input))
            return realFetch(input, init)
          },
        },
        storage,
        keystore: new MnemonicKeystore(readFileSync(mnemonicFile, "utf8").trim()),
        provider: viem(l1 as never),
      }
      const params: ZkMoneyPluginParams = {
        profileUrl: PROFILE,
        nodeApiKey: process.env.STAGING_AZTEC_NODE_API_KEY,
        account:
          ACCOUNT === "schnorr"
            ? schnorrKeystoreAccount(host.keystore)
            : keystoreAccount(host.keystore),
        sponsorship: sponsoredFpcSponsorship(),
      }
      const time = async <T>(label: string, run: () => Promise<T>): Promise<T> => {
        const t = performance.now()
        const value = await run()
        progress.timings[label] = Math.round(performance.now() - t)
        save()
        return value
      }
      const asset = { __type: "erc20" as const, contract: TST }
      const tstOf = (owner: Address) =>
        l1.readContract({ address: TST, abi: erc20Abi, functionName: "balanceOf", args: [owner] })
      const phase = (label: string) => {
        progress.leaks = { ...progress.leaks, [label]: tally(leaks.splice(0)) }
        save()
      }

      try {
        const plugin = await time("bootMs", async () => {
          const plugin = await createZkMoneyPlugin(host, params)
          await plugin.instanceId()
          return plugin
        })
        const account = await plugin.instanceId()
        const unit =
          10n **
          BigInt(await l1.readContract({ address: TST, abi: erc20Abi, functionName: "decimals" }))
        const [start] = await time("firstBalanceMs", () => plugin.balance([asset]))
        phase("boot")

        const shieldsNow = !progress.shieldTx
        if (shieldsNow) {
          progress.balanceBefore = start!.amount.toString()
          const operation = await time("prepareShieldMs", () =>
            plugin.prepareShield({ asset, amount: 5n * unit }),
          )
          progress.depositAddress = operation.depositAddress
          phase("prepareShield")
          await time("l1TransferMs", async () => {
            for (const txn of operation.txns) {
              const hash = await payer.sendTransaction(txn)
              await l1.waitForTransactionReceipt({ hash })
              progress.shieldTx = hash
            }
          })
        }
        const [shielded] = await time(shieldsNow ? "sweepToBalanceMs" : "resumedBalanceMs", () =>
          until(
            async () => {
              const balances = await plugin.balance([asset])
              await plugin.flush()
              storage.save()
              return balances
            },
            ([b]) => b!.amount > BigInt(progress.balanceBefore ?? "0"),
            40,
          ),
        )
        phase("sweep")

        if (TRANSFER_TO && !progress.transferTx) {
          const operation = await time("prepareTransferMs", () =>
            plugin.prepareTransfer({ asset, amount: unit / 2n }, TRANSFER_TO),
          )
          phase("prepareTransfer")
          const broadcaster = createZkMoneyBroadcaster(host.network, {
            nodeUrl: NODE,
            nodeApiKey: process.env.STAGING_AZTEC_NODE_API_KEY,
          })
          const before = (await plugin.balance([asset]))[0]!.amount
          progress.transferTx = (await broadcaster.broadcast(operation)).txHash
          save()
          // The PXE sees the transfer's spent notes only once it is mined; until then the next
          // private operation would spend them again.
          await time("transferMinedMs", () =>
            until(
              async () => (await plugin.balance([asset]))[0]!.amount,
              (amount) => amount < before,
              10,
            ),
          )
        }
        if (!progress.unshieldTx) {
          progress.unshieldRecipient = privateKeyToAccount(generatePrivateKey()).address
          const operation = await time("prepareUnshieldMs", () =>
            plugin.prepareUnshield({ asset, amount: unit }, progress.unshieldRecipient!),
          )
          phase("prepareUnshield")
          const broadcaster = createZkMoneyBroadcaster(host.network, {
            nodeUrl: NODE,
            nodeApiKey: process.env.STAGING_AZTEC_NODE_API_KEY,
          })
          const { txHash } = await time("broadcastMs", () => broadcaster.broadcast(operation))
          progress.unshieldTx = txHash
          save()
        }
        const released = await time("l1ReleaseMs", () =>
          until(
            () => tstOf(progress.unshieldRecipient!),
            (balance) => balance > 0n,
            90,
          ),
        )
        phase("release")
        await plugin.flush()
        storage.save()

        const report = {
          account,
          depositAddress: progress.depositAddress,
          shieldTx: progress.shieldTx,
          unshieldTx: progress.unshieldTx,
          balanceAfterSweep: shielded!.amount.toString(),
          l1Released: released.toString(),
          timings: progress.timings,
          storage: { held: storage.held(), keys: storage.data.size },
          hostCalls: tally(hostCalls),
          leaks: progress.leaks,
        }
        console.log(`KOHAKU_TESTNET_REPORT ${JSON.stringify(report)}`)
        expect(released).toBeGreaterThan(0n)
      } finally {
        globalThis.fetch = realFetch
        storage.save()
        save()
      }
    },
    3 * 60 * 60_000,
  )
})
