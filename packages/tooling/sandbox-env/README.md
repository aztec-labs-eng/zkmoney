# Sandbox environment

`@obsidion/sandbox-env` stands up the local sandbox around the Obsidion services: the Oxide L1 stack, the Obsidion contracts, funding, and the generated manifest and `.env.sandbox` files the services boot from. It also holds the local stand-ins for services Oxide hosts in production: `mock-oxide-tee/`, `resolver-service/` and `oxide-relayer/`. `pnpm sandbox:up` at the repo root drives all of it.

The [`run` skill](../../../.claude/skills/run/SKILL.md) is the runbook: bring-up, the stack's internals, wallet flows, migrations, Savings and vault holdings, a mainnet fork and troubleshooting.
