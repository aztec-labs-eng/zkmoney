// The origins an E2E world's snapshot is written with. A running world maps each to its own service; a browser
// in that world reaches the placeholders through its context's routes.
export const PLACEHOLDERS = {
  resolver: "http://resolver.e2e.invalid",
  enclave: "http://enclave.e2e.invalid",
  account: "http://account.e2e.invalid",
  config: "http://config.e2e.invalid",
  node: "http://node.e2e.invalid",
  /** The same node under a second name, for a spec that points the wallet at a custom node. */
  nodeAlias: "http://node-alias.e2e.invalid",
  l1: "http://l1.e2e.invalid",
  sdn: "http://sdn.e2e.invalid",
  coordinator: "http://coordinator.e2e.invalid",
  /** The mock OHTTP relay (mock-ohttp-relay): https, as a pin requires; a browser reaches it through its routes. */
  relay: "https://relay.e2e.invalid",
} as const

/** The wallet build's runtime profile URL: a world's browser routes it to that world's config-service. */
export const PROFILE_URL = `${PLACEHOLDERS.config}/profiles/sandbox.json`
