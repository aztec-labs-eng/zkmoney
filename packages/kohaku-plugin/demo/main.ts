/**
 * A Kohaku host in a web page, the way a wallet embeds the plugin. The page holds the keystore and
 * the plugin's storage; its origin relays the Aztec node and the L1 RPC (which need keys the page
 * must not hold) and signs L1 transactions with a test wallet.
 */
import { MnemonicKeystore, type Host, type Storage } from "@kohaku-eth/plugins"
import { viem } from "@kohaku-eth/provider/viem"
import { createPublicClient, erc20Abi, formatUnits, http, parseUnits, type Address } from "viem"
import { english, generateMnemonic } from "viem/accounts"
import { sepolia } from "viem/chains"
import {
  createZkMoneyBroadcaster,
  createZkMoneyPlugin,
  keystoreAccount,
  sponsoredFpcSponsorship,
  type ZkMoneyInstance,
} from "../src"

const PROFILE = "https://cdn.staging.zk.money/profiles/v6/current.json"
const NODE = "https://testnet-v6.rpc2.aztec-labs.com"
const TST = "0x6b9ef1a089feeff90695ac7cf19be39f4b8a0334" as Address
const asset = { __type: "erc20" as const, contract: TST }
const $ = (id: string) => document.getElementById(id)!

/** Kohaku `Storage` over one IndexedDB object store. */
class IdbStorage implements Storage {
  readonly _brand = "Storage" as const
  writes = 0
  chars = 0
  private db = new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open("kohaku-zkmoney-demo", 1)
    open.onupgradeneeded = () => open.result.createObjectStore("kv")
    open.onsuccess = () => resolve(open.result)
    open.onerror = () => reject(open.error)
  })

  private async run<T>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest<T>) {
    const store = (await this.db).transaction("kv", mode).objectStore("kv")
    return new Promise<T>((resolve, reject) => {
      const request = op(store)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
  }

  async get(key: string) {
    return (await this.run<string | undefined>("readonly", (s) => s.get(key))) ?? null
  }

  async set(key: string, value: string) {
    this.writes += 1
    this.chars += value.length
    await this.run("readwrite", (s) => s.put(value, key))
  }
}

const counts = {
  through: {} as Record<string, number>,
  provider: {} as Record<string, number>,
  around: {} as Record<string, number>,
}
const count = (bucket: keyof typeof counts, url: string) => {
  const host = new URL(url, location.href).host
  counts[bucket][host] = (counts[bucket][host] ?? 0) + 1
}
const urlOf = (input: RequestInfo | URL) =>
  typeof input === "string" ? input : input instanceof URL ? input.href : input.url

/** Counts what goes around the host: anything the page fetches that is not its own origin. */
const pageFetch = globalThis.fetch.bind(globalThis)
globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
  const url = urlOf(input)
  if (/^https?:/.test(url) && new URL(url).origin !== location.origin) count("around", url)
  return pageFetch(input, init)
}) as typeof fetch

const storage = new IdbStorage()
const l1 = createPublicClient({
  chain: sepolia,
  transport: http(`${location.origin}/rpc/l1`, {
    fetchFn: (input, init) => (count("provider", "https://sepolia"), pageFetch(input, init)),
  }),
})
let mnemonic = localStorage.getItem("kohaku-zkmoney-demo/mnemonic")
if (!mnemonic) {
  mnemonic = generateMnemonic(english)
  localStorage.setItem("kohaku-zkmoney-demo/mnemonic", mnemonic)
}
const host: Host = {
  network: {
    fetch: (input, init) => {
      const url = urlOf(input)
      count("through", url)
      return pageFetch(url.startsWith(NODE) ? `/rpc/aztec${url.slice(NODE.length)}` : input, init)
    },
  },
  storage,
  keystore: new MnemonicKeystore(mnemonic),
  provider: viem(l1 as never),
}
const broadcaster = createZkMoneyBroadcaster(host.network, { nodeUrl: NODE })

let plugin: ZkMoneyInstance | undefined
let decimals = 18
let wallet: Address | undefined

const render = () => {
  for (const bucket of ["through", "provider", "around"] as const) {
    const entries = Object.entries(counts[bucket])
    $(bucket).innerHTML = entries.length
      ? entries.map(([h, n]) => `<li>${h}: ${n}</li>`).join("")
      : "<li>None</li>"
  }
  $("storage").innerHTML = `<li>${storage.writes} writes</li><li>${(storage.chars / 1e6).toFixed(
    1,
  )} M characters written</li>`
}
setInterval(render, 1000)

const started = performance.now()
const log = (text: string, error = false) => {
  const item = document.createElement("li")
  item.textContent = `${((performance.now() - started) / 1000).toFixed(1).padStart(6)} s  ${text}`
  if (error) item.className = "error"
  $("activity").append(item)
}
const timed = async <T>(label: string, run: () => Promise<T>) => {
  const t = performance.now()
  const value = await run()
  log(`${label} (${((performance.now() - t) / 1000).toFixed(1)} s)`)
  return value
}
const tst = (amount: bigint) => `${formatUnits(amount, decimals)} TST`
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
const button = (id: string) => $(id) as HTMLButtonElement
const busy = async (run: () => Promise<void>) => {
  for (const id of ["open", "refresh", "deposit", "send", "withdraw"]) button(id).disabled = true
  try {
    await run()
  } catch (e) {
    log(`Stopped: ${(e as Error).message}`, true)
    console.error(e)
  } finally {
    button("open").disabled = !!plugin
    for (const id of ["refresh", "deposit", "send", "withdraw"]) button(id).disabled = !plugin
  }
}

const readBalance = async (): Promise<bigint> => {
  const [row] = await plugin!.balance([asset])
  $("balance").textContent = tst(row!.amount)
  return row!.amount
}

const walletBalance = async () => {
  const amount = await l1.readContract({
    address: TST,
    abi: erc20Abi,
    functionName: "balanceOf",
    args: [wallet!],
  })
  $("wallet").textContent = `${wallet} · ${tst(amount)}`
  return amount
}

button("open").onclick = () =>
  busy(async () => {
    decimals = await l1.readContract({ address: TST, abi: erc20Abi, functionName: "decimals" })
    wallet = ((await (await pageFetch("/test-wallet/address")).json()) as { address: Address })
      .address
    await walletBalance()
    const opened = await createZkMoneyPlugin(host, {
      profileUrl: PROFILE,
      account: keystoreAccount(host.keystore),
      sponsorship: sponsoredFpcSponsorship(),
    })
    $("account").textContent = await timed(
      "Opened the account: profile, Oxide deployment, PXE",
      () => opened.instanceId(),
    )
    plugin = opened
    await timed("Read the balance: PXE sync, deposit scan and claim", readBalance)
    await plugin.flush()
  })

button("refresh").onclick = () =>
  busy(async () => void (await timed("Read the balance", readBalance)))

button("deposit").onclick = () =>
  busy(async () => {
    const amount = parseUnits(($("deposit-amount") as HTMLInputElement).value, decimals)
    const before = await readBalance()
    const operation = await timed(
      "prepareShield: derived and announced a deposit address on L2",
      () => plugin!.prepareShield({ asset, amount }),
    )
    log(`Deposit address ${operation.depositAddress}`)
    const reply = (await (
      await pageFetch("/test-wallet/send", {
        method: "POST",
        body: JSON.stringify({
          txns: operation.txns.map((t) => ({ ...t, value: t.value.toString() })),
        }),
      })
    ).json()) as { hashes?: string[]; error?: string }
    if (!reply.hashes)
      throw new Error(`the test wallet did not send it, and no money moved: ${reply.error}`)
    log(`Test wallet sent ${tst(amount)} on Sepolia: ${reply.hashes.join(", ")}`)
    await walletBalance()
    log("Waiting for Oxide's relayer to move it into the account")
    const t = performance.now()
    for (;;) {
      const now = await readBalance().catch(() => before)
      if (now > before) {
        log(
          `Received ${tst(now - before)} (${((performance.now() - t) / 1000).toFixed(
            0,
          )} s after the L1 transaction)`,
        )
        break
      }
      await sleep(15_000)
    }
    await plugin!.flush()
  })

button("send").onclick = () =>
  busy(async () => {
    const amount = parseUnits(($("send-amount") as HTMLInputElement).value, decimals)
    const to = ($("send-to") as HTMLInputElement).value.trim()
    const before = await readBalance()
    const operation = await timed("prepareTransfer: proved on this device, TEE co-signed", () =>
      plugin!.prepareTransfer({ asset, amount }, to),
    )
    const { txHash } = await timed("Broadcast to the Aztec node", () =>
      broadcaster.broadcast(operation),
    )
    log(`Aztec tx ${txHash}`)
    const t = performance.now()
    for (;;) {
      if ((await readBalance().catch(() => before)) < before) {
        log(
          `Sent ${tst(amount)} to ${operation.to} (mined ${((performance.now() - t) / 1000).toFixed(
            0,
          )} s after the broadcast)`,
        )
        break
      }
      await sleep(10_000)
    }
    await plugin!.flush()
  })

button("withdraw").onclick = () =>
  busy(async () => {
    const amount = parseUnits(($("withdraw-amount") as HTMLInputElement).value, decimals)
    const before = await walletBalance()
    const operation = await timed("prepareUnshield: proved on this device, TEE co-signed", () =>
      plugin!.prepareUnshield({ asset, amount }, wallet!),
    )
    const { txHash } = await timed("Broadcast to the Aztec node", () =>
      broadcaster.broadcast(operation),
    )
    log(`Aztec tx ${txHash}`)
    await readBalance()
    await plugin!.flush()
    log("Waiting for the epoch proof; Oxide's relayer then releases it on Sepolia (about 40 min)")
    const t = performance.now()
    for (;;) {
      const now = await walletBalance().catch(() => before)
      if (now > before) {
        log(
          `Withdrew ${tst(now - before)} to ${wallet} (${((performance.now() - t) / 60_000).toFixed(
            0,
          )} min after the broadcast)`,
        )
        break
      }
      await sleep(30_000)
    }
  })
