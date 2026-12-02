# @obsidion/protocol

The zk.money protocol interface: the versioned contract every zk.money wallet programs against. Each version is a subpath (`@obsidion/protocol/v1`) holding only types. The behavior each version guarantees, the compatibility rules and the conformance checks are in [docs/protocol](../../docs/protocol/README.md).

`pnpm typecheck` compiles [`conformance/`](conformance/v1-consumer.ts), a consumer written against v1, so a change that would break a v1 consumer fails it.
