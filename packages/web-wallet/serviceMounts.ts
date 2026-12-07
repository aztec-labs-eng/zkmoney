import type { Plugin, ProxyOptions } from "vite"

/**
 * How the browser reaches the stack's services through this server. Each service is mounted whole at
 * a path, so `<path>/x` reaches `<target>/x`.
 *
 * `SANDBOX_PUBLIC_ORIGIN` names the https origin a tunnel, a cloud machine's published port or any
 * reverse proxy serves this server at. The page then sends each request for a mounted loopback
 * service to its mount on the page's own origin, so only this server's port has to be reachable. The
 * profile, the Oxide manifest and the chain keep their loopback URLs, and the wallet compares some of
 * them as identities (a resolver operator's gateway URL against the manifest's), so only where a
 * request goes changes, never what a document says.
 */

export type Setting = (name: string, fallback: string) => string

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"])

export function serviceMounts(setting: Setting): Record<string, string> {
  return {
    // Same-origin, so CORS-free; production fronts both behind the app origin the same way.
    // account-service listens on 8060, off the SIP ports 5060/5061 that browsers and undici fetch
    // refuse. The sandbox launcher still binds 5060, so sandbox-up sets ACCOUNT_SERVICE_TARGET.
    "/svc/account": setting("ACCOUNT_SERVICE_TARGET", "http://localhost:8060"),
    "/svc/enclave": setting("ENCLAVE_TARGET", "http://localhost:5071"),
    // The local sandbox's, which a page at a public origin reaches only through these mounts.
    "/svc/node": setting("AZTEC_NODE_TARGET", "http://localhost:8080"),
    "/svc/l1": setting("L1_RPC_TARGET", "http://localhost:8545"),
    "/svc/config": setting("CONFIG_SERVICE_TARGET", "http://localhost:8083"),
    "/svc/resolver": setting("RESOLVER_TARGET", "http://localhost:5070"),
    // The card services of vendor/zkmoney-card, which SANDBOX_CARD=1 starts. The control and registration mounts
    // come before `/svc/card`: the proxy takes the first mount whose path starts the request path.
    ...cardControlMount(setting),
    "/svc/card-vaults": setting("CARD_VAULTS_TARGET", "http://localhost:5113"),
    "/svc/card": setting("CARDHOLDER_API_TARGET", "http://localhost:5111"),
    "/svc/waitlist": setting("WAITLIST_TARGET", "http://localhost:5114"),
  }
}

/**
 * The control routes of the false card provider, which act as the provider and as a merchant. Mounted only when
 * CARD_CONTROL_TARGET names them, and never for a page at a public origin: anyone with that URL would reach them.
 */
function cardControlMount(setting: Setting): Record<string, string> {
  const target = setting("CARD_CONTROL_TARGET", "")
  return target && !setting("SANDBOX_PUBLIC_ORIGIN", "") ? { "/svc/card-control": target } : {}
}

export function mountProxies(mounts: Record<string, string>): Record<string, ProxyOptions> {
  return Object.fromEntries(
    Object.entries(mounts).map(([path, target]) => [
      path,
      {
        target,
        changeOrigin: true,
        // The node and the enclave RPC answer at the root, which an empty path misses.
        rewrite: (url: string) => url.slice(path.length).replace(/^(?!\/)/, "/"),
      },
    ]),
  )
}

/** Secure, so the page keeps passkeys and cross-origin isolation, at a DNS name a passkey RP can be. */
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
    throw new Error(`SANDBOX_PUBLIC_ORIGIN must be ${expected}, not "${raw}"`) // debt-check-ignore: the dev server's vite config, which runs in Node before any wallet code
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

/** Runs in the page, before the app, as its own script: it can reference nothing outside itself. */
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
