/** Shaped after the live staging document: schema v4, one entry, decimal-string `chainId`. */

export const MANIFEST_ENTRY = {
  schemaVersion: "1",
  label: "v5",
  key: "dai",
  gitSha: "5e839cdbfedb7cba359c20efa0324d52ab3af184",
  deployedAt: "2026-08-01T10:00:00.000Z",
  updatedAt: "2026-08-01T10:00:00.000Z",
  portal: "0xe9431B5A348CF701f10a707c10F71d3A3b8fDB70",
  l2Token: "0x095dbd2ca68a79e98182f7fd9103d361361044df646999f20ca6523437fde0c3",
  enclaveUrl: "http://54.144.26.3:8080/rpc",
  rollupVersion: "4127419662",
  chainId: "11155111",
  relayLedger: "0x0a5dbd2ca68a79e98182f7fd9103d361361044df646999f20ca6523437fde0c3",
  relayVault: "0x00000000000000000000000000000000000000a4",
  relayExecutor: "0x00000000000000000000000000000000000000a5",
  oxideWithdrawer: "0x00000000000000000000000000000000000000a6",
  token: "0x4cf7d9ef6ea6cbd3b008c9eb50bbe63b107b2d2e",
  nameRegistry: "0xf6f71b313ce6b2da11e17c8bd80fb11af9887cec",
  accountMetadataRegistry: "0x6666666666666666666666666666666666666666",
  accountFactory: "0x345e6f6b7a07f3010a2c7056c8bf4e412ca2dfec",
  registrationSIPAFactory: "0x7171717171717171717171717171717171717171",
  entryPoint: "0x4337084D9E255Ff0702461CF8895CE9E3b5Ff108",
  ensDomain: "oxidestaging.eth",
  registrationController: "0x5555555555555555555555555555555555555555",
  resolverGatewayUrl: "https://resolver.staging.example/gateway",
  resolverProofVerifier: "0x3333333333333333333333333333333333333333",
  features: {
    "fea-multistep": {
      project: "multistep",
      bridges: {},
      contracts: { multiStepExecutor: "0x1111111111111111111111111111111111111111" },
    },
  },
}

export function oxideManifest(overrides: { entry?: Record<string, unknown> } = {}) {
  return {
    schemaVersion: "4",
    deployments: [{ ...MANIFEST_ENTRY, ...overrides.entry }],
  }
}

export function jsonFetch(body: unknown, status = 200): typeof fetch {
  return (async () =>
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })) as unknown as typeof fetch
}
