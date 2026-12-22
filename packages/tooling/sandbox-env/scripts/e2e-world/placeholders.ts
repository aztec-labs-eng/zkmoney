export const PLACEHOLDERS = {
  resolver: "http://resolver.e2e.invalid",
  enclave: "http://enclave.e2e.invalid",
  account: "http://account.e2e.invalid",
  config: "http://config.e2e.invalid",
  node: "http://node.e2e.invalid",
  nodeAlias: "http://node-alias.e2e.invalid",
  l1: "http://l1.e2e.invalid",
  sdn: "http://sdn.e2e.invalid",
  coordinator: "http://coordinator.e2e.invalid",
} as const

export const PROFILE_URL = `${PLACEHOLDERS.config}/profiles/sandbox.json`
