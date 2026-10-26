import { spawn, type ChildProcess } from "node:child_process"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { Hex } from "viem"

/** One entry of the relayer's v4 deployment manifest. Unnamed addresses are zero, as in Oxide's own harness. */
export interface RelayerDeployment {
  label: string
  portal: string
  l2Token: string
  token: string
  rollupVersion: bigint
  nameRegistry?: string
  accountMetadataRegistry?: string
  sipaFactory?: string
  l2Broadcaster?: string
  depositSubsidy?: string
  withdrawalSubsidy?: string
  plainWithdrawalExecutor?: string
  operationExecutor?: string
  /** The deployment's features by id, such as a migration executor (`deployMigrationExecutorFeature`). */
  features?: Record<string, unknown>
}

export interface RelayerOptions {
  deployment: RelayerDeployment
  /** Earlier deployments on the same rollup; the relayer settles their withdrawals. */
  historical?: RelayerDeployment[]
  /** Signs withdrawals released from a historical deployment's portal: its key and TeeRegistry leaf. */
  teeSigner?: {
    secret: string
    portal: string
    l2Token: string
    teeRegistry: string
    leafIndex: bigint
  }
  /** Rows to report, by operation id. More can be added while the relayer runs. */
  watch?: Hex[]
  disableSubmission?: boolean
  /** Runs operations that pay no profit, as mainnet's relayer does: the record update pays none. */
  allowUnprofitable?: boolean
}

export type OperationRow = { status: string; reason?: string; attempts: number }

const ZERO = `0x${"00".repeat(20)}`
const RUNTIME = fileURLToPath(
  new URL("../../../../tooling/sandbox-env/oxide-relayer/runtime", import.meta.url),
)
const WORKER = fileURLToPath(new URL("./relayerWorker.mjs", import.meta.url))
/** Anvil account 9: its own nonce space beside the fixture deployer and the sequencer. */
const RELAYER_KEY = "0x2a871d0798f97d79848a013d4936a73bf4cc922c825d33c1cf7073dff6d409c6"
const SDN =
  "data:application/xml," +
  encodeURIComponent(
    "<sdnList><sdnEntry><idList><id><idType>Digital Currency Address - ETH</idType>" +
      "<idNumber>0x000000000000000000000000000000000000dead</idNumber></id></idList></sdnEntry></sdnList>",
  )

const entry = (d: RelayerDeployment) => ({
  enclaveUrl: "",
  nameRegistry: ZERO,
  accountMetadataRegistry: ZERO,
  sipaFactory: ZERO,
  l2Broadcaster: `0x${"00".repeat(32)}`,
  depositSubsidy: ZERO,
  withdrawalSubsidy: ZERO,
  proverSubsidy: ZERO,
  plainWithdrawalExecutor: ZERO,
  operationExecutor: ZERO,
  fpcFunder: ZERO,
  ...d,
  rollupVersion: String(d.rollupVersion),
})

/** An entry as a schema 5 deployment: its one bridge's portal and tokens under `bridges`. */
const deploymentOf = ({ portal, token, l2Token, ...shared }: ReturnType<typeof entry>) => ({
  ...shared,
  bridges: [{ portal, token, l2Token }],
})

/** Oxide's relayer in its own process, restartable over the same SQLite state. */
export class MigrationRelayer {
  private worker?: ChildProcess

  private constructor(private readonly configPath: string, private readonly statusPath: string) {}

  static async start(options: RelayerOptions): Promise<MigrationRelayer> {
    const dir = await mkdtemp(join(tmpdir(), "wallet-metadata-relayer-"))
    const manifest = join(dir, "manifest.json")
    await writeFile(
      manifest,
      JSON.stringify({
        schemaVersion: "5",
        deployments: [
          deploymentOf(entry(options.deployment)),
          ...(options.historical ?? []).map((d) => ({
            ...deploymentOf(entry(d)),
            withdrawalProtocol: "l1-operation",
          })),
        ],
      }),
    )
    const configPath = join(dir, "config.json")
    const statusPath = join(dir, "status.json")
    await writeFile(
      configPath,
      JSON.stringify({
        runtime: RUNTIME,
        manifest,
        chainId: 31337,
        l1Url: process.env.SANDBOX_L1_RPC_URL ?? "http://localhost:8545",
        nodeUrl: process.env.AZTEC_NODE_URL ?? "http://localhost:8080",
        privateKey: RELAYER_KEY,
        state: join(dir, "state-{portal}.sqlite"),
        sdnUrl: SDN,
        deployment: entry(options.deployment),
        teeSigner: options.teeSigner && {
          ...options.teeSigner,
          leafIndex: String(options.teeSigner.leafIndex),
        },
        watch: options.watch ?? [],
        disableSubmission: options.disableSubmission ?? false,
        allowUnprofitable: options.allowUnprofitable ?? false,
        status: statusPath,
      }),
    )
    const relayer = new MigrationRelayer(configPath, statusPath)
    await relayer.restart()
    return relayer
  }

  /** Restarts the worker over the same state, with `config` changed from this run on. */
  async restart(config: { allowUnprofitable?: boolean } = {}): Promise<void> {
    await this.stop()
    if (Object.keys(config).length) {
      const current = JSON.parse(await readFile(this.configPath, "utf8"))
      await writeFile(this.configPath, JSON.stringify({ ...current, ...config }))
    }
    await writeFile(this.statusPath, "{}")
    await rm(`${this.statusPath}.stored`, { force: true })
    this.worker = spawn(process.execPath, [WORKER, this.configPath], { stdio: "inherit" })
    await this.until((s) => (s.ready ? true : undefined))
  }

  async watch(ids: Hex[]): Promise<void> {
    const known = JSON.parse(await readFile(`${this.statusPath}.watch`, "utf8").catch(() => "[]"))
    await writeFile(`${this.statusPath}.watch`, JSON.stringify([...known, ...ids]))
  }

  /** The watched rows the store held when the worker last started, before discovery ran. */
  async stored(): Promise<Record<string, OperationRow>> {
    return JSON.parse(await readFile(`${this.statusPath}.stored`, "utf8"))
  }

  async status(): Promise<{ ready?: boolean; operations?: Record<string, OperationRow> }> {
    if (this.worker?.exitCode != null)
      throw new Error(`Relayer exited with ${this.worker.exitCode}`)
    return JSON.parse(await readFile(this.statusPath, "utf8").catch(() => "{}"))
  }

  async until<T>(
    read: (status: Awaited<ReturnType<MigrationRelayer["status"]>>) => T | undefined,
    timeout = 120_000,
  ): Promise<T> {
    const end = Date.now() + timeout
    while (Date.now() < end) {
      const value = read(await this.status())
      if (value !== undefined) return value
      await new Promise((done) => setTimeout(done, 200))
    }
    throw new Error("Timed out waiting for the relayer")
  }

  async stop(): Promise<void> {
    const worker = this.worker
    this.worker = undefined
    if (!worker || worker.exitCode !== null) return
    const exited = new Promise((done) => worker.once("exit", done))
    worker.kill("SIGTERM")
    await exited
  }
}
