import { execFileSync, spawn, type ChildProcess } from "node:child_process"
import { existsSync } from "node:fs"
import { mkdtemp, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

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
  /** Runs operations that pay no profit, as mainnet's relayer does: the record update pays none. */
  allowUnprofitable?: boolean
}

const ZERO = `0x${"00".repeat(20)}`
const RUNTIME = fileURLToPath(
  new URL("../../../../tooling/sandbox-env/oxide-relayer/runtime", import.meta.url),
)
const RUNNER = fileURLToPath(
  new URL("../../../../tooling/sandbox-env/oxide-relayer/run.sh", import.meta.url),
)
const WORKER = fileURLToPath(new URL("./relayerWorker.mjs", import.meta.url))

/** The worker's withdrawal signer: the sandbox builds the relayer runtime without it. */
function buildTestSigner(): void {
  if (existsSync(join(RUNTIME, "yarn-project/tee-enclave/dest/signer.js"))) return
  console.log("[migrationRelayer] building the relayer runtime's test signer")
  execFileSync(RUNNER, ["--build-only", "--build-test-signer"], { stdio: "inherit" })
}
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
    buildTestSigner()
    const dir = await mkdtemp(join(tmpdir(), "wallet-metadata-relayer-"))
    const manifest = join(dir, "manifest.json")
    await writeFile(
      manifest,
      JSON.stringify({
        schemaVersion: "5",
        deployments: [deploymentOf(entry(options.deployment))],
      }),
    )
    const configPath = join(dir, "config.json")
    const statusPath = join(dir, "status.json")
    await writeFile(
      configPath,
      JSON.stringify({
        runtime: RUNTIME,
        manifest,
        l1Url: process.env.SANDBOX_L1_RPC_URL ?? "http://localhost:8545",
        nodeUrl: process.env.AZTEC_NODE_URL ?? "http://localhost:8080",
        privateKey: RELAYER_KEY,
        state: join(dir, "state-{portal}.sqlite"),
        sdnUrl: SDN,
        deployment: entry(options.deployment),
        allowUnprofitable: options.allowUnprofitable ?? false,
        status: statusPath,
      }),
    )
    const relayer = new MigrationRelayer(configPath, statusPath)
    await relayer.restart()
    return relayer
  }

  /** Restarts the worker over the same state. */
  async restart(): Promise<void> {
    await this.stop()
    await writeFile(this.statusPath, "{}")
    this.worker = spawn(process.execPath, [WORKER, this.configPath], { stdio: "inherit" })
    const end = Date.now() + 120_000
    while (Date.now() < end) {
      if (this.worker.exitCode != null)
        throw new Error(`Relayer exited with ${this.worker.exitCode}`)
      const status = JSON.parse(await readFile(this.statusPath, "utf8").catch(() => "{}"))
      if (status.ready) return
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
