import { execFile, execFileSync } from "node:child_process"
import { createConnection } from "node:net"
import { promisify } from "node:util"
import { e2eBuildEnv } from "../build-env.js"
import { requiredPorts, timeouts, type RunConfig } from "./config.js"
import type { CoordinatorControlClient } from "./control-client.js"
import type { ManagedProcess, ProcessManager } from "./processes.js"

const execFileAsync = promisify(execFile)

export type SharedServices = {
  coordinator: ManagedProcess
  preview: ManagedProcess
}

function listening(port: number) {
  return new Promise<boolean>((resolve) => {
    const socket = createConnection({ host: "127.0.0.1", port })
    socket.setTimeout(1000)
    socket.once("connect", () => {
      socket.destroy()
      resolve(true)
    })
    socket.once("error", () => {
      socket.destroy()
      resolve(false)
    })
    socket.once("timeout", () => {
      socket.destroy()
      resolve(false)
    })
  })
}

async function waitUntil(
  check: () => Promise<unknown>,
  timeoutMs: number,
  signal: AbortSignal,
  serviceExited?: () => boolean,
) {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  while (Date.now() < deadline) {
    signal.throwIfAborted()
    if (serviceExited?.()) throw new Error("Service exited before readiness")
    try {
      await check()
      return
    } catch (error) {
      lastError = error
      await new Promise((resolve) => setTimeout(resolve, 1000))
    }
  }
  throw new Error(`Service readiness timed out: ${lastError}`)
}

async function requireFreePorts(config: RunConfig) {
  for (const port of [...requiredPorts, config.coordinatorPort])
    if (await listening(port))
      throw new Error(`Port ${port} is already in use; shared E2E needs its own fresh stack`)
}

export async function setupStack(
  config: RunConfig,
  processes: ProcessManager,
  signal: AbortSignal,
  onStackStart: () => void,
) {
  await requireFreePorts(config)
  const relayerKey = execFileSync(
    "cast",
    ["wallet", "private-key", "test test test test test test test test test test test junk", "8"],
    { encoding: "utf8" },
  ).trim()
  onStackStart()
  await processes.run(
    "stack",
    ["sandbox:up", "--no-ticker"],
    {
      SANDBOX_RELAYER_PRIVATE_KEY: relayerKey,
      // Parallel suites fill enough Anvil blocks to make EIP-1559 base fees dominate the small
      // swap fixtures. Keep the shared harness deterministic; ordinary local sandboxes retain
      // Anvil's default fee market.
      SANDBOX_ANVIL_DETERMINISTIC_FEES: "1",
    },
    timeouts.stack,
    true,
  )
  // The bracket keeps a wrapper whose argv carries this literal from matching as the relayer.
  await waitUntil(
    () => execFileAsync("pgrep", ["-f", "[o]xide-relayer/dist/bin/oxide-relayer.js"]),
    timeouts.relayer,
    signal,
  )
  await processes.run(
    "web-build",
    ["--dir", "packages/web-wallet", "build"],
    e2eBuildEnv,
    timeouts.build,
    true,
  )
}

export function startSharedServices(config: RunConfig, processes: ProcessManager): SharedServices {
  return {
    coordinator: processes.start(
      "coordinator",
      ["--dir", "packages/sdk", "exec", "tsx", "test/shared-stack/server.ts"],
      { E2E_CONTROL_KEY: config.controlKey },
    ),
    preview: processes.start(
      "web-preview",
      [
        "--dir",
        "packages/web-wallet",
        "preview",
        "--host",
        "127.0.0.1",
        "--port",
        "5499",
        "--strictPort",
      ],
      e2eBuildEnv,
    ),
  }
}

export async function runPreflight(
  config: RunConfig,
  processes: ProcessManager,
  coordinator: CoordinatorControlClient,
  services: SharedServices,
  signal: AbortSignal,
) {
  console.log("Waiting for the fixture coordinator")
  await waitUntil(
    () => coordinator.health(),
    timeouts.coordinator,
    signal,
    () => services.coordinator.child.exitCode !== null,
  )
  console.log("Fixture coordinator ready; waiting for the web preview")
  await waitUntil(
    async () => {
      const response = await fetch("http://127.0.0.1:5499", {
        signal: AbortSignal.timeout(2000),
      })
      if (!response.ok) throw new Error(`Preview: HTTP ${response.status}`)
    },
    timeouts.preview,
    signal,
    () => services.preview.child.exitCode !== null,
  )
  console.log("Web preview ready; running preflight")
  await processes.runLive(
    "preflight",
    ["--dir", "packages/web-wallet", "test:e2e", "--project=preflight"],
    {
      E2E_SUITE_ID: "preflight",
      E2E_REPORT_DIR: `${config.resultsDir}/preflight`,
    },
    timeouts.preflight,
  )
}

export async function verifySharedServices(coordinator: CoordinatorControlClient) {
  const health = await coordinator.health()
  const response = await fetch("http://127.0.0.1:5499", {
    signal: AbortSignal.timeout(5000),
  })
  if (!response.ok) throw new Error(`Preview: HTTP ${response.status}`)
  return health
}
