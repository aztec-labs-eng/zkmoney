# SDK/Backend Refactor Plan

## Overview

This document outlines the architectural decisions for separating deployment/admin logic from the client-facing SDK (`@obsidion/sdk` / `packages/aztec-contracts`) to the backend (`packages/backend`).

## Problem Statement

The current SDK (`packages/aztec-contracts`) exposes deployment and admin functionality that should not be available in production client apps (wallet-web, wallet-mobile). This includes:

- FPC deployment (`FPCService.deployFPC`, `deploySponsoredFPC`)
- Fee juice bridging (`FeeJuiceBridgingService.bridge`, `bridgeAndClaim`)
- Module deployment (`EcdsaK256AuthenticatorService.deployModule`, `AutoShielderService.deployModule`)
- Admin operations (e.g., `EmailRegistryService` admin functions)

## Decision: Optional Deployer Account Pattern

### Approach

Services accept an **optional `deployer?: BaseAccount`** constructor parameter:

- **Without deployer**: Deployment/admin methods throw with a clear error message
- **With deployer**: Full functionality available (deployment, admin operations)

This is simpler than creating a separate `DeployerClient` abstraction and achieves the same goal.

### Why Not DeployerClient?

We considered a dedicated `DeployerClient` interface but decided against it:

| Approach | Pros | Cons |
|----------|------|------|
| Optional `deployer?: BaseAccount` | Simple, less code, no new abstraction | - |
| `DeployerClient` interface | More explicit boundary | Over-engineering, same result with more code |

The only scenario requiring `DeployerClient` would be L1 interaction (bridging), but that's moving to backend entirely.

### Implementation Pattern

```typescript
class FPCService {
  constructor(
    private wallet: ObsidionWallet,
    private contractService: ContractService,
    private deployer?: BaseAccount, // Optional!
  ) {}

  // User-facing methods - always available
  async getFPC(...) { ... }
  async createFeePaymentMethod(...) { ... }

  // Deployment methods - require deployer
  async deployFPC(...) {
    if (!this.deployer) {
      throw new Error(
        "Deployment not available. Service initialized without deployer. " +
        "Use backend deployer service for deployment operations."
      )
    }
    // ... deployment logic using this.deployer
  }
}
```

### Usage

**In Production Apps (wallet-web, wallet-mobile):**
```typescript
// No deployer - deployment methods will throw
const fpcService = FPCService.getInstance(wallet, contractService)
await fpcService.getFPC(...)  // Works
await fpcService.deployFPC(...) // Throws!
```

**In Tests/Backend:**
```typescript
// With deployer - full functionality
const fpcService = FPCService.getInstance(wallet, contractService, deployerAccount)
await fpcService.deployFPC(...) // Works
```

## Service Split Pattern

For services with both user-facing and admin-only operations, we use a **split service pattern**:

### Example: AutoShielder

Already implemented correctly:

| Service | Location | Purpose |
|---------|----------|---------|
| `AutoShielderService` | SDK (`packages/aztec-contracts`) | User operations: install, setup, uninstall |
| `AutoShielderAdminService` | Backend (`packages/backend`) | Admin operations: executeAutoShield |

### Services Requiring Split

| Service | Current State | Action Required |
|---------|---------------|-----------------|
| `FPCService` | All in SDK | Add optional deployer guard |
| `FeeJuiceBridgingService` | All in SDK | Move to backend entirely (needs L1 client) |
| `EmailRegistryService` | Split incomplete | Move admin logic to `packages/backend/email-registry` |
| `AutoShielderAdminService` | In SDK | Move to `packages/backend/auto-shielder` |
| `EcdsaK256AuthenticatorService` | All in SDK | Keep in SDK with optional deployer |

## What Stays in SDK

### Always Available (No Deployer Required)

- **ContractService**: Registry operations, artifact fetching, address storage
- **FPCService**: `getFPC()`, `getAssetAddress()`, `createFeePaymentMethod()`, `createSponsoredFeePaymentMethod()`
- **TokenService**: All balance/transfer operations
- **PayToEmailService**: User-initiated contract creation (user pays their own fees)
- **AuthenticatorServices**: `getAuthenticator()`, `createAuthenticator()`, query methods
- **AutoShielderService**: `install()`, `setup()`, `uninstall()`, query methods

### Requires Deployer (Guarded)

- **FPCService**: `deployFPC()`, `deploySponsoredFPC()`
- **ServiceContractBase**: `deployContract()`
- **AuthenticatorServices**: `deployModule()`
- **AutoShielderService**: `deployModule()`

## What Moves to Backend

### Entirely New Location

| Component | Current | New Location |
|-----------|---------|--------------|
| `FeeJuiceBridgingService` | `packages/aztec-contracts/src/services/` | `packages/backend/fees/src/bridging/` |
| `AutoShielderAdminService` | `packages/aztec-contracts/src/services/modules/` | `packages/backend/auto-shielder/src/` |
| Fee-related tests | `packages/aztec-contracts/test/fees/` | `packages/backend/fees/test/` |

### Backend Server Structure

```
packages/backend/
├── fees/
│   ├── src/
│   │   ├── wallet/
│   │   │   └── FeeWallet.ts          # Existing
│   │   └── bridging/
│   │       └── FeeJuiceBridgingService.ts  # Move here
│   └── test/
│       └── *.test.ts                  # Move fee tests here
├── auto-shielder/
│   ├── src/
│   │   └── AutoShielderAdminService.ts    # Move here
│   └── app.ts                         # Existing server
├── email-registry/
│   ├── src/
│   │   └── EmailRegistryAdminService.ts   # Create/move admin logic
│   └── app.ts                         # Existing server
```

## Testing Strategy

### Why Deployer in Services?

Services need deployment capability during tests because:
1. Same service instance may request deployment multiple times
2. Test isolation requires fresh deployments
3. Avoids complex "deploy once, share everywhere" coordination

### Test Setup Pattern

```typescript
// test/setup.ts
export async function setupWithDeployer() {
  const wallet = await createTestWallet()
  const deployerAccount = await getTestDeployerAccount()
  
  // Initialize services with deployer for tests
  ContractService.getInstance(storage, wallet.node, wallet.pxe, "sandbox")
  FPCService.getInstance(wallet, ContractService.getInstance(), deployerAccount)
  
  return { wallet, deployerAccount }
}
```

### Test File Organization

| Test Type | Location |
|-----------|----------|
| User-facing SDK tests | `packages/aztec-contracts/test/` |
| Deployment/admin tests | `packages/backend/*/test/` |
| Integration tests | `packages/backend/test/integration/` |

## PayToEmailService: Special Case

`PayToEmailService.createPayToEmail()` deploys a contract, but this is **user-initiated deployment** where:
- The user pays their own fees
- Each pay-to-email instance is unique per user
- This is core user functionality, not admin

**Decision**: Keep `createPayToEmail()` in SDK. This is different from infrastructure deployment.

## Migration Steps

### Phase 1: Add Deployer Guards
1. Add optional `deployer?: BaseAccount` to service constructors
2. Add guard checks to deployment methods
3. Update error messages to be helpful

### Phase 2: Move Admin Services
1. Move `AutoShielderAdminService` to `packages/backend/auto-shielder/`
2. Create `EmailRegistryAdminService` in `packages/backend/email-registry/`
3. Move `FeeJuiceBridgingService` to `packages/backend/fees/`

### Phase 3: Move Tests
1. Move deployment-focused tests to backend packages
2. Keep user-facing tests in SDK package
3. Update CI to run both test suites

### Phase 4: Update Imports
1. Update backend services to import from SDK where needed
2. Update wallet apps to not pass deployer accounts
3. Clean up unused exports from SDK

## Benefits

1. **Security**: Production apps cannot accidentally trigger deployments
2. **Bundle Size**: Wallet apps don't include deployment code paths
3. **API Clarity**: SDK consumers see only user-relevant methods
4. **Minimal Refactor**: Keeping deployer as constructor param preserves existing test patterns
5. **Clear Separation**: Admin services live in backend, user services in SDK

## Open Questions

- [ ] Should `ServiceContractBase` remain in SDK or move to a shared package?
- [ ] How to handle shared types between SDK and backend?
- [ ] CI pipeline changes needed?

---

*Document created: January 2026*
*Last updated: January 2026*
