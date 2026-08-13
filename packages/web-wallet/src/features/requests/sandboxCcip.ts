import { ccipRequest, type CcipRequestParameters } from "viem"

const LOCAL_RESOLVER_HOSTS = new Set(["localhost", "127.0.0.1"])

/** Keep sandbox CCIP reads same-origin so a local resolver does not need browser CORS headers. */
export function rewriteSandboxResolverUrl(url: string, origin = window.location.origin): string {
  const parsed = new URL(url)
  if (!LOCAL_RESOLVER_HOSTS.has(parsed.hostname) || parsed.port !== "5070") return url
  const resolverOrigin = `${parsed.protocol}//${parsed.host}`
  return `${origin}/svc/resolver${url.slice(resolverOrigin.length)}`
}

export function sandboxCcipRequest(params: CcipRequestParameters) {
  return ccipRequest({
    ...params,
    urls: params.urls.map((url) => rewriteSandboxResolverUrl(url)),
  })
}
