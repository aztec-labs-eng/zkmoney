---
title: Launch gate
---

# Launch gate — zk.money web wallet

[← All scorecards](README.md#component-groupings)

The bar for launch is not green cards. It is three outcomes (Mitch, 2026-07-29), plus the standing
requirement that we can ship fixes fast:

1. **Users don't lose funds.**
2. **Services survive launch load.** 1k new users/day is the measuring stick for every safety
   factor.
3. **Failures are detected quickly and recovered smoothly.**

A check earns **High** priority iff its fix serves one of these. Everything else on the cards stays
tracked at Medium or Low — worked when there is slack, never silently dropped. Priorities here
mirror the Linear issues.

## High — the gate

**Users don't lose funds**

- [ULT-510](https://linear.app/aztec-labs/issue/ULT-510) — deploy the prod operator-key target
  (KMS domainOwner, no raw keys)
- [ULT-511](https://linear.app/aztec-labs/issue/ULT-511) — bound account-service sponsorship
  (`updateUserL2Address` + `/bundler/deploy`)
- [ULT-512](https://linear.app/aztec-labs/issue/ULT-512) — gate writes to the address-registry
  bucket

**Services survive launch load (1k users/day)**

- [ULT-519](https://linear.app/aztec-labs/issue/ULT-519) — load-test onboarding; safety factor vs
  1k signups/day (the account service is the only throughput-capped service in the launch set)

**Quick detection, smooth recovery**

- [ULT-516](https://linear.app/aztec-labs/issue/ULT-516) — account-service alarms (funding monitor
  → SNS) + request tracing
- [ULT-517](https://linear.app/aztec-labs/issue/ULT-517) — JWK-cron heartbeat, PasswordFPC balance,
  registry-staleness alerts
- [ULT-518](https://linear.app/aztec-labs/issue/ULT-518) — fee-reserve, App-Attest cap, and escrow
  refund-window monitors
- [ULT-504](https://linear.app/aztec-labs/issue/ULT-504) — Sentry, PII-minimal (client-side
  detection)
- [ULT-523](https://linear.app/aztec-labs/issue/ULT-523) — account-service RDS restore drill
- [ULT-524](https://linear.app/aztec-labs/issue/ULT-524) — registry object-version restore +
  email-registry DB restore drill

**Ship fixes fast**

- [ULT-331](https://linear.app/aztec-labs/issue/ULT-331) — exercise the prod deploy path end to end
- [ULT-508](https://linear.app/aztec-labs/issue/ULT-508) — deploy workflows for the launch
  topology: email-registry uncommented; prod contracts workflow + registry publish

## Medium / Low — nice-to-do

- **Medium:** [ULT-506](https://linear.app/aztec-labs/issue/ULT-506) nuke the fees package ·
  [ULT-507](https://linear.app/aztec-labs/issue/ULT-507) PasswordFPC-only fee-juice bridging ·
  [ULT-513](https://linear.app/aztec-labs/issue/ULT-513) external audit (see accepted reds) ·
  [ULT-514](https://linear.app/aztec-labs/issue/ULT-514) shared-secrets rotation ·
  [ULT-515](https://linear.app/aztec-labs/issue/ULT-515) migrations ledger + schema-rollback drill ·
  [ULT-521](https://linear.app/aztec-labs/issue/ULT-521) proving-cost measure + fee top-up path ·
  [ULT-525](https://linear.app/aztec-labs/issue/ULT-525) redeploy-and-repoint drill ·
  [ULT-489](https://linear.app/aztec-labs/issue/ULT-489) MSK-derived paylink secret (SDK-complete;
  the user-facing recovery flow rides the recovery kit) ·
  [ULT-227](https://linear.app/aztec-labs/issue/ULT-227) readiness/metrics endpoints ·
  [ULT-420](https://linear.app/aztec-labs/issue/ULT-420) LabsBox criticals pass
- **Low:** [ULT-520](https://linear.app/aztec-labs/issue/ULT-520) horizontal-scale path ·
  [ULT-522](https://linear.app/aztec-labs/issue/ULT-522) registry read-path load test

## Accepted reds — need a sign-off, not work

Each of these ships red at launch unless someone decides otherwise. Each needs a named signer
before launch day.

1. **No zk.money-scoped external audit** of the account/paylink/FPC circuits + sdk (ULT-513 is
   Medium). Near-term slice: a review of the new ClaimFPC, which its author has asked for.
2. **Signing-key recovery disabled at launch** — its fee path needed sponsorFPC, which stays off
   mainnet because its unconditional sponsorship is drainable
   ([wallet-contracts Resilience](wallet-contracts-scorecard.md#resilience)). The on-chain recovery
   entrypoint has since been removed from the account contract.
3. **No recovery kit** — journey 11 (recover onto a new device) has no shipped path on either
   client ([user-journeys.md](user-journeys.md)).
4. **Web local-state loss** — paylink secrets and escrow addresses are re-derivable from the
   passkey alone (ULT-489: nonce-derived keys + constant `initHash`;
   `PaylinkService.recoverPaylinks` enumerates and refunds with no link and no local state). No
   client surfaces the recovery flow yet — that rides the recovery kit (accepted red #3)
   ([web-wallet Resilience](web-wallet-scorecard.md#resilience)).
