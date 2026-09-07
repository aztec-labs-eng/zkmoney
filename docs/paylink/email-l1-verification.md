# Email paylink L1 withdrawal verification

Implementation branch: `codex/email-paylink-l1-withdrawal`, based on `bf231efcd`. Verified locally on 2026-09-07. No production deployment or policy update was performed.

## Verified behavior

- Signed-in recipients can submit an email escrow's L1 claim with registered sponsorship. Visitors can submit with the escrow voucher and no account identity.
- Google verification binds a fresh proof to the Ethereum destination. The L1 proof remains in memory; existing encrypted L2 proof caching is preserved.
- New email links offer voucher funding under the existing allowance rules. Existing unvouchered links retain signup and registered withdrawal routes.
- Address edits, network changes and closed attempts discard late verification results. Duplicate verification/submission is guarded. Address screening and fee eligibility are checked before submission.
- Withdrawal recovery uses an opaque link identity rather than an ambiguous zero initialization hash. A known broadcast hash survives receipt failure and can advance from the indexed burn through the existing tracker.

## Automated evidence

| Check | Result |
| --- | --- |
| SDK claim builders, public API rejection paths and gas inventory | 23 tests passed |
| Direct/email ClaimFPC sandbox suite | 3 tests passed |
| Email contract suite with real recipient proving enabled | 5 tests passed |
| Front-core proof generation/cache and link identity | 54 tests passed |
| Front-core bridge and submission tracking, including rejected-broadcast recovery | 117 tests passed |
| Backend ClaimFPC policy/hash tests | 22 tests passed |
| Full web suite | 126 files, 1,062 tests passed |
| SDK, front-core and web builds; web typecheck | Passed |
| Diff whitespace validation | Passed |

The real-prover contract test submitted a genuine proof for destination A directly to destination B, bypassing the SDK validation. The contract rejected B, left the escrow unclaimed, and accepted A afterward.

The ClaimFPC suite finalized both email burns through the production finalization builder and upstream Pool. Each recipient's ERC20 balance increased by exactly `900000000000000000` raw units, the escrow amount less tips. Sandbox L1 receipts: voucher `0x8f730813aaaa63a94a928115e251a1653b4022cdaf466f3030e81352219a7dc7`; registered `0xdd0e3b568aef160d2351933aeb8a4a7b24fc710218de495b0ef0360b4912be2c`. These are local-chain receipts, not public-network transactions. Gas entries were measured from actual sponsored batches and remain within the existing default caps.

## Actionable findings

All four actionable findings from the subsequent requested code review were addressed: submission recovery now checks node receipts and restores retry for dropped/reverted transactions; OAuth attempts are cancellable and use separate relay keys; the SDK rejection assertion and stale mocks were repaired; and submission tracking moved into front-core. The tracker skips live submissions so it cannot mistake the pre-broadcast hash for a dropped transaction. This document records the implementation evidence, not approval to merge.

## Coverage

Reviewed destination/proof binding, visitor account independence, callback races, ephemeral proof lifetime, dependency layering, sponsorship policy and measured gas, recovery persistence, backward-compatible optional SDK inputs, tests and documentation. Generated proof fixtures were restored after testing. Existing build chunk/dynamic-import warnings and Reown's offline configuration fallback did not fail checks.

## Verdict

The implementation remains a draft pending live Google browser validation. The formerly failing mocked SDK suite now passes with the email input-validation tests (8 tests total). Withdrawal and submission-tracking regression tests pass (117 tests); the full web suite passes 1,062 tests, including expired-relay cleanup. Front-core and web builds and web typecheck pass. These auth and concurrency changes still require live integration validation: the browser environment has no Google client ID configured, and a permitted test email is needed. The existing shared sandbox API also reports an unavailable database and needs healthy wiring before a full browser flow. The passing contract and settlement tests use their own sandbox fixtures and do not establish live OAuth integration. Follow the email withdrawal smoke procedure in `docs/sandbox-e2e-runbook.md` before rollout. No mobile or Apple web support is included in this scope.
