# Test Codebase Refactoring Summary

## Goal

Simplify the test codebase by leveraging `getDefaultSendOptions` override in `ObsidionWalletTest`,
which automatically provides sponsored fee payment by default.

## Service & Test Rules

### Service Methods

- All service methods must have `getDefaultSendOptions` as an internal fallback when `options` are
  not provided.
- This means: **no need to pass `options` to any service method call** — they handle it internally.

### Test Files

- **Service method calls** (e.g., `tokenService.deployToken()`,
  `emailRegistryService.registerEmail()`):
  - Do NOT pass `options` — services use `getDefaultSendOptions` internally.
- **Direct contract calls** (e.g., `contract.methods.foo().send()`):

  - MUST pass explicit fee options:
    `{ from: account.getAddress(), fee: { paymentMethod: sponsoredFeePaymentMethod } }`
  - Use `sponsoredFeePaymentMethod` returned from `setupTest()`.

- **Best practice**: Use service methods as much as possible, especially if the test is dedicated to
  that service. Only use direct `contract.methods.foo()` calls when necessary (e.g., setup steps
  like minting tokens).

## Changes Made

1. **Renamed** `feePaymentMethod` → `sponsoredFeePaymentMethod` in `helper.ts` and all test files
   for clarity.

2. **Removed** explicit `deployOptions` from `setupTest()` return — services now call
   `getDefaultSendOptions` internally.

3. **Updated service methods** to add `getDefaultSendOptions` fallback where missing (e.g.,
   `switchAuthenticator` in `ObsidionAccount`).

4. **Kept** `sponsoredFeePaymentMethod` in `setupTest()` return for direct contract calls that don't
   go through services.

5. **Removed** `options` variable and parameter from all service method calls in tests — no longer
   needed.

## Files Affected

- `helper.ts` — updated `setupTest()` and `setupAdditionalPXE()`
- `ObsidionAccount.ts` — added `getDefaultSendOptions` fallback to `switchAuthenticator`
- ~17 test files across: `account/`, `auto-shield/`, `email/`, `escrow_account/`, `recovery/`,
  `tokenService/`, `authenticators/`
