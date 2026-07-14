# wallet-mobile — Changes Summary

All changes made to bring wallet-mobile to a minimal releasable state with real data and optimized performance.

---

## Phase 1 — Minimal Releasable State

### Mocked data removal
- Removed mocked balances, transactions, and contacts (Niall, Porco)
- Removed all hardcoded token lists and fake transaction entries

### Token consolidation (USDC-only)
- Removed DAI, WETH, and other Aztec tokens — app now supports USDC only
- `initialTokensToLoad: ["USDC"]` in `App.tsx` `ObsidionAppProvider`
- `TokenService.REQUIRED_CONTRACTS` updated to only `["USDC", "tokenDripper"]`
- Simplified `displaySymbol()` in `helpers.ts` — removed WETH→ETH mapping
- Updated all fallback symbols from `"ETH"` to `"USDC"` across send flow components
- Removed USD price feed and conversion logic (USDC is 1:1 with USD)

### QR code removal
- Removed QR code from `ReceiveModal`, kept address copy and share only

### UI cleanup
- Removed "Reset All Data (Debug)" button
- Removed Explore tab from bottom navigation
- Simplified `SelectAmountCard` to single USDC amount input (no USD/token swap)
- Simplified `SummaryHeader` to show single amount in token symbol

### Type refactoring
- Refactored mobile components to use `front-core`'s `Asset` and `Transaction` types directly instead of local types

### Faucet
- Consolidated faucet to a single inline button that directly drips USDC
- Ensured USDC is tracked on first install via `initialTokensToLoad`

---

## Phase 2 — Real Balances & Transactions

### Balance loading
- Wired real balances using `useAsset` hook from `front-core`
- Asset loading configured via `ObsidionAppProvider` with `initialTokensToLoad: ["USDC"]`

### Transaction persistence
- Implemented transaction list polling (3s interval) using `TransactionStore.getTransactions()`
- Added `TransactionQueueManager` and `globalEventEmitter` listeners for live transaction updates
- Transactions persist to storage and display on reload

---

## Bug Fixes

### Send flow — "Next" button stuck on self-transfer
- Passed `front-core`'s `validateAddress` to `AddressInput` for correct Aztec address validation
- **File**: `EnterRecipientAndTokenModal.tsx`

### Balance loading indicator
- Replaced `"..."` placeholder text with `ActivityIndicator` spinner while balance loads
- **File**: `BalanceCard.tsx`

### Tab bar sizing
- Increased bottom tab bar height after Explore tab removal (`height: 90`)
- **File**: `App.tsx`

### Initial UI loading stuck (3+ minutes)
- Root cause: `useAsset` hook's init called `loadAssets` without `tokensToUpdateBalance`, causing PXE note decryption for ALL faucet tokens (DAI, USDC, WETH)
- Fix: Scoped initial load to only USDC via `initialTokensToLoad` prop
- **Files**: `App.tsx`, `useAsset.ts` (front-core)

### Redundant loadAssets calls
- Removed second `loadAssets` call from `AccountScreen.tsx` `useEffect` — the `useAsset` hook's init already handles it
- **File**: `AccountScreen.tsx`

### Mocked network fee
- Removed hardcoded `networkFee = 0.15` and its display
- **File**: `TransactionCompletionModal.tsx`

### Balance load on modal close
- Closing `SendFlowModal` without sending no longer triggers `loadAssets`
- Added `onSendComplete` prop — only fires after successful send
- **Files**: `SendFlowModal.tsx`, `TransactionCompletionModal.tsx`, `AccountScreen.tsx`

### Receive modal back button
- Wrapped root `App` component in `SafeAreaProvider` from `react-native-safe-area-context`
- **File**: `App.tsx`

### Transaction list ordering
- Sorted transactions by `timestamp` descending (latest first)
- **File**: `TransactionsList.tsx`

### Block sync "infinite stuck"
- Root cause: `onSendComplete` called `loadAssets` without scoping to USDC, which triggered `simulatePublicCall` for WETH/DAI/USDC concurrently. The heavy RPCs starved `getL2Tips()` needed by block sync.
- Fix: Scoped `onSendComplete`'s `loadAssets` to USDC only
- **File**: `AccountScreen.tsx` (now `HomeScreen.tsx`)

### RunningPromise.trigger behavior fix
- Changed `RunningPromise.trigger` to properly `await this.fn()` before logging completion
- **File**: `mobile/aztec/foundation/src/promise/running-promise.ts`

### TokenService mock revert
- Reverted temporary `getTokenPrice` hardcoded mock ($1850 ETH) back to original implementation fetching from email registry
- **File**: `TokenService.ts`

---

## Performance Optimizations

### Removed world state sync polling (`ObsidionWallet.ts`)
- `simulatePublicCalls` previously called `getBlockNumber()` + polled `getWorldStateSyncStatus()` up to 20 times (100ms each) before every simulation
- This added 200ms–2s latency per call and was unnecessary for view calls
- **Savings**: ~200ms–2s per `simulatePublicCalls` invocation

### Cached `_getNodeInfo()` with 30s TTL (`ObsidionWallet.ts`)
- Old `_getNodeInfo()` made 2 RPCs (`getNodeInfo` + `getBlockHeader`) on every call
- New `_getCachedNodeInfo()` caches the result for 30 seconds and deduplicates concurrent calls by sharing the same promise
- **Savings**: 2 RPCs per subsequent call within cache window

### Batched `fetchTokenInformation` into single RPC (`TokenService.ts`)
- Previously: 3 separate `simulatePublicCall` invocations for name, symbol, decimals — each creating a full `Tx` (~150KB binary, ~300KB JSON) with `ChonkProof.empty()`
- Now: 3 `FunctionCall`s batched into 1 `simulatePublicCalls` call
- Removed dead `getTokenName`, `getTokenSymbol`, `getTokenDecimals` private methods
- **Savings**: ~600KB JSON payload, 2 RPC roundtrips, 4 RPCs for node info

### Net impact per `fetchTokenInformation` (cache miss)
| Metric | Before | After |
|--------|--------|-------|
| Node info RPCs | 6 (2×3) | 2 (cached) |
| World state sync RPCs | 6+ (2+×3) | 0 |
| simulatePublicCalls RPCs | 3 | 1 |
| JSON payload | ~900KB+ | ~300KB |
| Estimated latency | ~3.6–6s | ~1.2s |

---

## Navigation Restructure

### Merged Account into Home
- `HomeScreen` now handles both states:
  - No account → shows `HomeEmptyView` (create account flow)
  - Account exists → shows balance, send/receive/faucet, recent transactions (max 3)
- Removed Account tab from bottom navigation

### Added Activity tab
- New `ActivityScreen` showing full transaction history (no limit)
- Uses `clock.fill` / `schedule` icon in tab bar
- Added icon mapping in `icon-symbol.tsx`

### TransactionsList `maxItems` prop
- Added optional `maxItems` prop to `TransactionsList`
- Home passes `maxItems={3}`, Activity shows all

### BackButton improvements
- Increased touch target from 32×32 to 40×40
- Added `hitSlop` of 16px in all directions (effective ~72×72)
- Fixed `borderRadius` from `1332` to `20`

### ReceiveModal fixes
- Explicitly set `SafeAreaView edges={["top", "bottom"]}`
- Added `zIndex: 10` to header
- Updated spacer width to match new button size

---

## Files Changed

### `packages/mobile/wallet-mobile/`
| File | Changes |
|------|---------|
| `App.tsx` | SafeAreaProvider wrap, USDC initialTokensToLoad, Activity tab replaces Account |
| `src/screens/HomeScreen.tsx` | Complete rewrite — merged Account content, conditional create-account/balance view |
| `src/screens/ActivityScreen.tsx` | **New** — full transaction history screen |
| `src/screens/AccountScreen.tsx` | Now unused (superseded by HomeScreen) |
| `src/components/Send/TransactionCompletionModal.tsx` | Removed network fee, USDC fallback, onSend callback |
| `src/components/Send/SendFlowModal.tsx` | Added onSendComplete prop |
| `src/components/Send/EnterRecipientAndTokenModal.tsx` | USDC fallback, validateAddress |
| `src/components/ui/SelectAmountCard.tsx` | Simplified to single USDC input |
| `src/components/ui/SummaryHeader.tsx` | Simplified amount display, toFixed(2) |
| `src/components/ui/BackButton.tsx` | Larger touch target, hitSlop, fixed borderRadius |
| `src/components/ui/icon-symbol.tsx` | Added clock.fill mapping |
| `src/components/Transactions/TransactionsList.tsx` | Sort by timestamp desc, maxItems prop |
| `src/components/Receive/ReceiveModal.tsx` | SafeAreaView edges, header z-index, spacer width |
| `src/utils/helpers.ts` | Simplified displaySymbol |

### `packages/aztec-contracts/`
| File | Changes |
|------|---------|
| `src/obsidion/ObsidionWallet.ts` | Removed world state sync polling, added _getCachedNodeInfo with 30s TTL |
| `src/services/TokenService.ts` | Batched fetchTokenInformation, removed dead methods, reverted price mock, USDC contracts |

### `packages/mobile/aztec/`
| File | Changes |
|------|---------|
| `foundation/src/promise/running-promise.ts` | Fixed trigger() to await fn() before logging |
