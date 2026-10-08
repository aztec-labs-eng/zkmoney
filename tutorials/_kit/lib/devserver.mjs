import { spawn } from "node:child_process"
import { createServer as listen } from "node:net"

export const freePort = () =>
  new Promise((resolve, reject) => {
    const probe = listen()
    probe.once("error", reject)
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })

/**
 * Serves a vite app (e.g. packages/launch-campaign-web) on a free loopback port
 * for a capture segment that needs a second origin. `env` overlays the process
 * env — point the app's client-side service URLs back at the dev origin itself
 * (e.g. `VITE_ZKMONEY_API_URL` to `<origin>/api`) so its fire-and-forget pings
 * stay inside the capture box and the route stubs can answer them.
 *
 * Returns { origin, port, close } — close() is idempotent.
 */
export async function startViteServer(packageDir, { env = {}, timeoutMs = 45_000, port } = {}) {
  const usePort = port ?? (await freePort())
  const origin = `http://127.0.0.1:${usePort}`
  const proc = spawn(
    "pnpm",
    ["exec", "vite", "--port", String(usePort), "--strictPort", "--host", "127.0.0.1"],
    {
      cwd: packageDir,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    },
  )
  let exited = null
  proc.once("exit", (code) => (exited = code))
  const stderr = []
  proc.stderr.on("data", (chunk) => stderr.push(chunk))

  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (exited !== null) {
      throw new Error(
        `vite dev server exited (${exited}) before ready:\n${Buffer.concat(stderr).toString()}`,
      )
    }
    try {
      const res = await fetch(origin, { signal: AbortSignal.timeout(2000) })
      if (res.status < 500) break
    } catch {
      // Not up yet.
    }
    if (Date.now() > deadline) {
      proc.kill("SIGKILL")
      throw new Error(`vite dev server did not answer ${origin} within ${timeoutMs}ms`)
    }
    await new Promise((r) => setTimeout(r, 250))
  }

  let closed = false
  return {
    origin,
    port: usePort,
    close() {
      if (closed) return
      closed = true
      proc.kill("SIGTERM")
    },
  }
}
