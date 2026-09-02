---
findings:
  - principle: speculative-abstraction
    severity: advisory
    location: design/0001-parallel-fpc-rails/impl-design.md:41
    suggested_change: Remove the unused-slot gate and require both `MAX_RAILS` entries to be configured.
  - principle: duplication
    severity: advisory
    location: design/0001-parallel-fpc-rails/impl-design.md:131
    suggested_change: Delete the `sipaGateway.ts` registration broadcast change and use `createWebRegistrationBroadcaster` in `packages/web-wallet/src/features/onboarding/webRegistrationBroadcast.ts`.
  - principle: test-sprawl
    severity: advisory
    location: cs-2 verify_command
    suggested_change: Put the registration-rail ClaimFPC cases in `packages/sdk/test/fpc/claimFpc.test.ts`, which owns ClaimFPC e2e.
---

## Findings

Three advisory findings. No finding blocks the design. The findings remove an unused rail slot, duplicate routing work, and one new ClaimFPC test file.
