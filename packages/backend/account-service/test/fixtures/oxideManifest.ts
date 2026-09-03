/**
 * One manifest fixture, fed to both this service's loader and front-core's, so the parity test can
 * prove the two produce the same tuple. Shaped after the live staging document: schema v3, a top
 * level `shared` block, and `chainId` as a decimal STRING.
 */

export const MANIFEST_CURRENT = {
  version: "v5",
  gitSha: "5e839cdbfedb7cba359c20efa0324d52ab3af184",
  timestamp: "2026-08-01T10:00:00.000Z",
  portal: "0xe9431B5A348CF701f10a707c10F71d3A3b8fDB70",
  l2Token: "0x095dbd2ca68a79e98182f7fd9103d361361044df646999f20ca6523437fde0c3",
  enclaveUrl: "http://54.144.26.3:8080/rpc",
  rollupVersion: "4127419662",
  pool: "0x1111111111111111111111111111111111111111",
  depositFeeStore: "0x2222222222222222222222222222222222222222",
  l2SipaBroadcaster: "0x0a5dbd2ca68a79e98182f7fd9103d361361044df646999f20ca6523437fde0c3",
}

export const MANIFEST_SHARED = {
  chainId: "11155111",
  token: "0x4cf7d9ef6ea6cbd3b008c9eb50bbe63b107b2d2e",
  nameRegistry: "0xf6f71b313ce6b2da11e17c8bd80fb11af9887cec",
  accountMetadataRegistry: "0x6666666666666666666666666666666666666666",
  accountFactory: "0x345e6f6b7a07f3010a2c7056c8bf4e412ca2dfec",
  paymaster: "0xc7a7ced6f500ba064429ee2d592bde08ad500ff9",
  entryPoint: "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108",
  ensDomain: "oxidestaging.eth",
  registrationController: "0x5555555555555555555555555555555555555555",
  resolverGatewayUrl: "https://resolver.staging.example/gateway",
  resolverProofVerifier: "0x3333333333333333333333333333333333333333",
}

export function oxideManifest(
  overrides: { shared?: Record<string, unknown>; current?: Record<string, unknown> } = {},
) {
  return {
    schemaVersion: "3",
    shared: { ...MANIFEST_SHARED, ...overrides.shared },
    versions: { v5: { current: { ...MANIFEST_CURRENT, ...overrides.current } } },
  }
}

export function jsonFetch(body: unknown, status = 200): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch
}
