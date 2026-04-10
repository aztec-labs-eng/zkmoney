# Sandbox Deposit Flow -- Bug Report

Session: 2026-04-10

---

## Bug 1: `start-servers-sandbox.sh` -- Services crash with react-native esbuild error

**Symptom:** ENS gateway and bridge-relayer crash on startup with:
```
ERROR: Unexpected "typeof"
.../packages/mobile/node_modules/.pnpm/react-native@0.76.9.../index.js:15:7
```

**Root cause:** `@obsidion/l1-bridge` declares `viem: ^2.21.0` (standard viem) as a dependency. Every other root workspace package uses `viem: npm:@aztec/viem@2.38.2` (aliased). Since no regular viem exists in the root pnpm store, pnpm resolves l1-bridge's viem to the **mobile workspace's** copy at `packages/mobile/node_modules/.pnpm/viem@2.47.11...`. This causes esbuild/tsx to traverse into `packages/mobile/node_modules/`, where it encounters `react-native` and fails on Flow syntax.

Confirmed via:
```
ls -la packages/l1-bridge/node_modules/viem
# -> ../../mobile/node_modules/.pnpm/viem@2.47.11.../node_modules/viem
```

**Fix:** Change `l1-bridge/package.json` from `"viem": "^2.21.0"` to `"viem": "npm:@aztec/viem@2.38.2"`, then `pnpm install`. `@aztec/viem` is a superset of standard viem, so l1-bridge works fine with it.

**Files:** `packages/l1-bridge/package.json`

---

## Bug 2: `start-servers-sandbox.sh` -- Docker/Postgres not started properly

**Symptom:** ENS gateway tag registration fails with `ECONNREFUSED` on port 5432. The script's `docker compose up -d 2>/dev/null || echo "Docker not available"` silently swallows Docker failures.

**Root cause:** Three issues:
1. Script doesn't check if Docker daemon is running before `docker compose up -d`
2. Script only starts email-registry Postgres (port 5433), not ens-gateway Postgres (port 5432)
3. Script runs `psql` migration on the host (not installed), silently fails via `|| echo`

**Fix:**
- Add Docker daemon check at top of script; auto-open Docker Desktop if not running, wait up to 30s
- Add `(cd "$BACKEND_DIR/ens-gateway" && docker compose up -d)` for ens-gateway Postgres
- Wait for Postgres readiness via `docker exec ... pg_isready` (runs inside the container)
- Run ens-gateway migration via `docker exec -i ens-gateway-db psql ...` instead of host `psql`

**Files:** `packages/mobile/wallet-mobile/scripts/start-servers-sandbox.sh`

---

## Bug 3: `start-servers-sandbox.sh` -- Missing bridge-relayer and full ens-gateway

**Symptom:** Bridge-relayer not started. ENS gateway started in `TAG_RESOLVER_ONLY=true` mode, which disables CCIP-Read resolution, deposit-address endpoint, and sweep polling.

**Root cause:** The script was written before the deposit flow was added. It only starts 4 services (email-registry, paylink-storage, ens-gateway in tag-only mode, address-registry).

**Fix:**
- Start ens-gateway in full mode (remove `TAG_RESOLVER_ONLY=true`, add `GATEWAY_SIGNER_PRIVATE_KEY`, `RELAYER_URL`, `ADDRESS_REGISTRY_URL` env vars)
- Add bridge-relayer service with `RELAYER_PRIVATE_KEY`, `ADDRESS_REGISTRY_URL`, `IS_SANDBOX=true`
- Start address-registry BEFORE ens-gateway and bridge-relayer (they fetch L1 addresses from it)
- Add port 3457 to the kill list and trap cleanup

**Files:** `packages/mobile/wallet-mobile/scripts/start-servers-sandbox.sh`

---

## Bug 4: `NumpadView.swift` -- Duplicate type declarations

**Symptom:** Xcode build fails with "invalid redeclaration of 'NumpadKey'" across multiple screens.

**Root cause:** `NumpadKey` enum and `NumpadButtonStyle` struct are declared in both `NumpadTypes.swift` (the dedicated types file) and `NumpadView.swift`. Both files are compiled into the same module via the podspec's `**/*.swift` glob.

**Fix:** Remove the duplicate `enum NumpadKey` and `struct NumpadButtonStyle` from `NumpadView.swift`. Keep them only in `NumpadTypes.swift`.

**Files:** `packages/mobile/wallet-mobile/modules/native-ui/ios/Components/NumpadView.swift`

---

## Bug 5: `settings.tsx` -- Missing `useAssetContext` import

**Symptom:** TypeScript error: `Cannot find name 'useAssetContext'`.

**Root cause:** `useAssetContext` is used but not imported. Only `useAztecContext` and `useBalance` are imported from `@obsidion/front-core`.

**Fix:** Add `useAssetContext` to the import:
```typescript
import { useAztecContext, useAssetContext, useBalance } from "@obsidion/front-core"
```

**Files:** `packages/mobile/wallet-mobile/app/(tabs)/settings.tsx`

---

## Bug 6: `handleMaybeLater` -- App Attest assertion blocks tag registration on simulator

**Symptom:** `[handleMaybeLater] auto-tag failed: Tagging public key not derived`

**Root cause:** `generateTagAssertion()` always fails on iOS simulator (no App Attest hardware). The `.catch()` returns `{}`, making `attestAssertion` undefined. The `assert(attestAssertion, ...)` then throws, preventing `registerTag` from being called.

**Fix:** Skip the attestation assert on simulator:
```typescript
if (!IS_SIMULATOR) {
  assert(attestAssertion, "Tagging public key not derived")
}
```
The server already accepts registrations without attestation when `IS_TEST_MODE=true`.

**Files:** `packages/mobile/wallet-mobile/app/(tabs)/index.tsx`

---

## Bug 7: `useDepositFlow` -- `userTag` empty when deposit flow fires (stale closure + timing)

**Symptom:** Deposit address fetch URL is `http://localhost:5030/deposit-address/` with no tag, causing 404.

**Root cause:** Two interacting issues:

1. **Stale closure:** `handleTransferManually` captures `userTag` from the render when the callback was created. React state updates (`setUserTag`) don't update existing callback closures.

2. **Timing race:** On sandbox, `openDepositFlow` immediately calls `handleTransferManually()` (skipping the wallet picker). But `userTag` may not yet be populated:
   - **Fresh onboarding:** `handleMaybeLater` registers the tag, but `setUserTag` is in a different component (`OnboardingFlow` vs `HomeWithAccount`) -- the state can't be shared directly.
   - **App reload:** The `useEffect` that fetches `/resolve-owner` is async and may not have completed by the time the user taps "Deposit".

**Fix:**
- Use a `useRef(userTag)` kept in sync via `useEffect` so callbacks always read the latest value
- Add a `waitForTag()` helper that polls the ref (up to 5s) before proceeding
- Guard `handleTransferManually` to show an error if tag is still empty after waiting
- Also: `handleMaybeLater` can't call `setUserTag` because it's in `OnboardingFlow` while `setUserTag` is in `HomeWithAccount`. The tag must be fetched from the server via `/resolve-owner` after onboarding completes.

**Files:** `packages/mobile/wallet-mobile/src/hooks/useDepositFlow.ts`, `packages/mobile/wallet-mobile/app/(tabs)/index.tsx`

---

## Bug 8 (ROOT CAUSE): `resolveTag` -- rollupId mismatch between registration and lookup

**Symptom:** Server logs `[deposit-address] User found: NOT FOUND` even though tag was just registered (stealth keys verified).

**Root cause:** The `PgUserStore.resolveTag()` SQL query JOINs on `lb.rollup_id = $2`:
```sql
JOIN l2_bindings lb ON lb.user_id = u.id AND lb.rollup_id = $2 AND lb.is_active = true
```

The two sides use different values:

| Side | Value | Source |
|------|-------|--------|
| **Registration** (mobile `handleMaybeLater`) | `rollupAddress` = L1 rollup contract address (e.g., `0x...`) | `useAztecContext().rollupAddress` from `nodeInfo.l1ContractAddresses.rollupAddress` |
| **Lookup** (gateway deposit-address route) | `config.rollupId` = `""` (empty) | `process.env.ROLLUP_ID ?? ""` (env var not set in start script) |

The JOIN fails because `"0xabc..." !== ""`, returning zero rows.

Additional issue: `handleMaybeLater`'s `useCallback` dependency array is `[onComplete, getSecretKey, obsidionAccount]` -- it does NOT include `rollupAddress`. If the callback is created before `rollupAddress` is set (via PXE init), it captures `""` from the initial state. Whether it captures `""` or the real address depends on React render timing.

**Fix options:**

1. **(Recommended)** Make `resolveTag` skip the `rollup_id` filter when `rollupId` is empty:
   ```typescript
   // If rollupId is empty, match any rollup (single-rollup deployments)
   const query = rollupId
     ? `...JOIN l2_bindings lb ON lb.user_id = u.id AND lb.rollup_id = $2 AND lb.is_active = true...`
     : `...JOIN l2_bindings lb ON lb.user_id = u.id AND lb.is_active = true...`
   ```

2. Add `rollupAddress` to `handleMaybeLater`'s dependency array for correctness.

3. Alternatively, set `ROLLUP_ID` in the start script (but this requires knowing the dynamic L1 address).

**Files:** `packages/backend/ens-gateway/src/stores/PgUserStore.ts`, `packages/mobile/wallet-mobile/app/(tabs)/index.tsx`

---

## Summary: Fix Order

| Priority | Bug | Effort |
|----------|-----|--------|
| 1 | Bug 1: l1-bridge viem alias | 1 line in package.json + `pnpm install` |
| 2 | Bug 4: NumpadView duplicate types | Delete 18 lines |
| 3 | Bug 5: settings.tsx missing import | 1 line |
| 4 | Bug 2+3: start-servers-sandbox.sh | ~50 lines rewrite |
| 5 | Bug 6: attestation assert on simulator | 3 lines |
| 6 | Bug 8: resolveTag rollupId mismatch | ~15 lines server + 1 line deps |
| 7 | Bug 7: userTag stale closure | ~20 lines (ref + waitForTag) |
