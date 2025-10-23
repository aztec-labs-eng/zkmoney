# Mobile Wrapper Packages

## Overview

This document explains the wrapper package architecture used to ensure that `front-core` and
`aztec-contracts` use mobile-specific Aztec dependencies when imported by `wallet-mobile`.

## Problem

1. **`front-core` and `aztec-contracts` must remain environment-agnostic** - They need to work in
   both `wallet-web` (browser) and `wallet-mobile` (React Native)
2. **`wallet-mobile` needs mobile-specific Aztec forks** - The mobile packages use native
   implementations (bb-rn.js, acvm_rn_js) instead of WASM
3. **`pnpm.overrides` only work within a workspace** - They don't affect packages linked via `link:`
   protocol

## Solution: Wrapper Packages

We created two wrapper packages within the mobile workspace:

### 1. `front-core-mobile`

- **Location**: `/packages/mobile/front-core-mobile/`
- **Purpose**: Re-exports everything from `@obsidion/front-core` but ensures mobile Aztec
  dependencies are used
- **Dependencies**: Uses `workspace:*` for mobile forks, `link:` for the original front-core

### 2. `aztec-contracts-mobile`

- **Location**: `/packages/mobile/aztec-contracts-mobile/`
- **Purpose**: Re-exports everything from `@obsidion/sdk` but ensures mobile Aztec dependencies are
  used
- **Dependencies**: Uses `workspace:*` for mobile forks, `link:` for the original aztec-contracts

## How It Works

### Before (Broken):

```
wallet-mobile
  └─ @obsidion/front-core (link:../../front-core)
       └─ @aztec/pxe@2.0.3 (npm - uses LazyProtocolContractsProvider with dynamic imports)
            └─ @aztec/foundation@2.0.3 (npm - uses BarretenbergSync)
                 └─ ERROR: BarretenbergSync not exported by bb-rn.js
```

### After (Fixed):

```
wallet-mobile
  └─ @obsidion/front-core (workspace:../front-core-mobile)
       └─ @aztec/pxe (workspace:../pxe - uses StaticProtocolContractsProvider)
            └─ @aztec/foundation (workspace:../foundation - uses BarretenbergNative)
                 └─ bb-rn.js (mobile native implementation)
                      ✅ SUCCESS
```

## Package Structure

```
packages/mobile/
├── front-core-mobile/
│   ├── package.json          # Declares mobile Aztec deps + link to front-core
│   ├── src/index.ts          # Re-exports everything from front-core
│   └── tsconfig.json
├── aztec-contracts-mobile/
│   ├── package.json          # Declares mobile Aztec deps + link to aztec-contracts
│   ├── src/index.ts          # Re-exports everything from aztec-contracts
│   └── tsconfig.json
└── wallet-mobile/
    └── package.json          # Uses workspace:../front-core-mobile and workspace:../aztec-contracts-mobile
```

## Key Benefits

1. ✅ **No Metro resolver needed** - Dependencies are resolved correctly by pnpm
2. ✅ **`front-core` and `aztec-contracts` remain environment-agnostic** - They don't know about
   mobile
3. ✅ **Mobile forks are automatically used** - The wrapper packages are in the mobile workspace
   with `pnpm.overrides`
4. ✅ **No dynamic imports** - Uses `StaticProtocolContractsProvider` from mobile PXE fork
5. ✅ **Type safety** - All TypeScript types are consistent across the mobile workspace

## Maintenance

When adding new exports to `front-core` or `aztec-contracts`:

- **No changes needed** - The wrappers use `export * from` which automatically re-exports everything

When updating Aztec dependencies:

- Update versions in `/packages/mobile/package.json` `pnpm.overrides`
- Run `pnpm install` in the mobile workspace

## Alternative Approaches Considered

1. **Move front-core/aztec-contracts into mobile workspace** - ❌ Would break wallet-web
2. **Use Metro resolver** - ❌ Complex, fragile, hard to maintain
3. **Dependency injection** - ❌ Would require major refactoring of front-core
4. **pnpm patch** - ❌ Requires maintaining patches for every update

The wrapper package approach is the cleanest solution that maintains separation of concerns while
ensuring correct dependency resolution.
