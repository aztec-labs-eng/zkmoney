# Triage runbook

## Trust assumptions

In `docs/conventions/trust-assumptions.md`; cite the TA ID.

## Profiles

### full-stack

The stack the project's `run` skill brings up.

## Observability

- Logs: `/tmp/webwallet-sandbox-logs/*.log` (`aztec.log`, `anvil.log`, `servers.log`, ...), or `$SANDBOX_LOG_DIR` when set.
- Database: `psql postgresql://postgres:postgres@localhost:5432/account_service`, `psql postgresql://postgres:postgres@localhost:5434/zkmoney_api`.

## Known limitations

- The Oxide TEE fleet is mocked and the sandbox relayer runs with `--allow-unprofitable`, so production relaying, fees and subsidies cannot be reproduced.
- Real passkey authenticators and PRF behavior are not available headless.
