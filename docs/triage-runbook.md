---
title: Triage runbook
---

# Triage runbook

How `/sf:triage` brings up and probes the local stack to reproduce a bug report.

## Trust assumptions

A report whose trigger needs a [trust assumption](conventions/trust-assumptions.md) to fail is out of scope; cite the TA ID.

## Profiles

### full-stack

- Use when: every report.
- Stack: what the project's [`run` skill](../.claude/skills/run/SKILL.md) brings up — the Aztec sandbox, contracts, backend services and the web wallet dev server.

## Observability

- Logs: `/tmp/webwallet-sandbox-logs/*.log` (`aztec.log`, `anvil.log`, `servers.log`, ...), or `$SANDBOX_LOG_DIR` when set.
- account-service database: `psql postgresql://postgres:postgres@localhost:5432/account_service`
- zkmoney-api database: `psql postgresql://postgres:postgres@localhost:5434/zkmoney_api`

## Known limitations

- The Oxide TEE fleet is mocked and the sandbox relayer runs with `--allow-unprofitable`, so production relaying, fees and subsidies cannot be reproduced.
- Real passkey authenticators and PRF behavior are not available headless.
