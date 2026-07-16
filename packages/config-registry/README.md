# @obsidion/config-registry

Canonical config-registry document schema + consumer client. The single root config for every deployed environment: service endpoints, L1/L2 network identity, per-profile L2 contract addresses, and a reference to oxide's env-registry manifest. Successor to the address-registry pattern.

Dependency-free leaf, safe to consume from mobile, backend services, and the system dashboard.

- `@obsidion/config-registry/schema`: types, validation (`parseConfigEntry` / `parseConfigDocument`), URL layout helpers.
- `@obsidion/config-registry/client`: `ConfigRegistryClient` (fetch + validate + identity guards for env/chainId/l1Network + sequence rollback protection + ETag caching via an injectable store), plus `requireProfile` / `requireService` selection helpers.

```ts
const client = new ConfigRegistryClient({
  endpointUrl: "https://config.zk.money/v1/prod.json",
  expected: { env: "prod", chainId: "1", l1Network: "mainnet" },
})
const doc = await client.load() // falls back to last-accepted cache when offline
const profile = requireProfile(doc, "v4")
// profile.oxide is structurally an OxideEnvProfile; hand it to OxideEnvRegistryClient
```

Published by `packages/backend/config-service`.
