import type { Plugin, ProxyOptions } from "vite"

export type Setting = (name: string, fallback: string) => string

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"])

export function serviceMounts(setting: Setting): Record<string, string> {
  return {
    "/svc/account": setting("ACCOUNT_SERVICE_TARGET", "http://localhost:8060"),
    "/svc/enclave": setting("ENCLAVE_TARGET", "http://localhost:5071"),
    "/svc/node": setting("AZTEC_NODE_TARGET", "http://localhost:8080"),
    "/svc/l1": setting("L1_RPC_TARGET", "http://localhost:8545"),
    "/svc/config": setting("CONFIG_SERVICE_TARGET", "http://localhost:8083"),
    "/svc/resolver": setting("RESOLVER_TARGET", "http://localhost:5070"),
  }
}

export function mountProxies(mounts: Record<string, string>): Record<string, ProxyOptions> {
  return Object.fromEntries(
    Object.entries(mounts).map(([path, target]) => [
      path,
      {
        target,
        changeOrigin: true,
        rewrite: (url: string) => url.slice(path.length).replace(/^(?!\/)/, "/"),
      },
    ]),
  )
}

export function parsePublicOrigin(raw: string): URL | undefined {
  if (!raw) return undefined
  let url: URL | undefined
  try {
    url = new URL(raw)
  } catch {
    url = undefined
  }
  const isOrigin =
    url?.protocol === "https:" &&
    url.origin === raw.replace(/\/$/, "") &&
    !/^[\d.]+$|^\[/.test(url.hostname)
  if (!isOrigin) {
    const expected = "an https origin at a DNS name, such as https://wallet.example.dev"
    throw new Error(`SANDBOX_PUBLIC_ORIGIN must be ${expected}, not "${raw}"`)
  }
  return url
}

export function publicOrigin(origin: URL, mounts: Record<string, string>): Plugin {
  const loopback = Object.fromEntries(
    Object.entries(mounts).flatMap(([path, target]) => {
      const url = new URL(target)
      return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname) ? [[url.port, path]] : []
    }),
  )
  return {
    name: "sandbox-public-origin",
    config: () => ({ server: { allowedHosts: [origin.hostname] } }),
    transformIndexHtml: () => [
      {
        tag: "script",
        children: `(${rebaseLoopbackRequests})(${JSON.stringify(loopback)})`,
        injectTo: "head-prepend",
      },
    ],
  }
}

function rebaseLoopbackRequests(mounts: Record<string, string>) {
  const send = globalThis.fetch
  globalThis.fetch = function (input, init) {
    const url = input instanceof Request ? input.url : String(input)
    const match = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):(\d+)(?=[/?#]|$)/.exec(url)
    const mount = match && mounts[match[1]!]
    if (!mount) return send(input, init)
    const rebased = location.origin + mount + url.slice(match[0].length)
    return send(input instanceof Request ? new Request(rebased, input) : rebased, init)
  }
}
