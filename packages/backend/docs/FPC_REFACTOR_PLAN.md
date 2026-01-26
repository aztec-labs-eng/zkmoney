# FPC Architecture Refactor Plan

## Goal

Simplify fee payment by **always deploying our own SponsorFPC** for both sandbox and testnet, eliminating the need to support two different FPC interfaces (`ObsidionFeeJuicePaymentMethod` vs Aztec's `SponsoredFeePaymentMethod`).

---

## Current Architecture (Problems)

### Two FPC Interfaces
- **Aztec's `SponsoredFPC`**: Uses `SponsoredFeePaymentMethod` with different function selectors
- **Our `SponsorFPC`**: Uses `ObsidionFeeJuicePaymentMethod` with `fee_entrypoint_private(u128, Field)`

### Inconsistencies
1. **Sandbox**: Skips deploying our FPC, uses Aztec's pre-deployed FPC
2. **Testnet**: Deploys our FPC, but uses `SponsoredFeePaymentMethod` (wrong class!)
3. **Frontend `ObsidionWallet`**: Uses `ObsidionFeeJuicePaymentMethod` (expects our FPC interface)

### Root Bug
`deploy.ts` line 246 and 583 use `new SponsoredFeePaymentMethod(ourFPCAddress)` which calls Aztec's FPC functions, but our contract has different functions → selector `0x23d77f89` not found error.

---

## New Architecture (Simplified)

### One FPC Interface Everywhere
- Always deploy our own `SponsorFPC`
- Always use `ObsidionFeeJuicePaymentMethod`
- Aztec's `SponsoredFeePaymentMethod` only used for bootstrap operations (before our FPC exists)

### Environment Behavior

| Environment | Our FPC Deployed | Default Payment Method |
|-------------|------------------|------------------------|
| Sandbox | ✅ Yes | `ObsidionFeeJuicePaymentMethod` |
| Testnet | ✅ Yes | `ObsidionFeeJuicePaymentMethod` |

### Bootstrap Flow (Both Environments)

1. Use Aztec's `SponsoredFeePaymentMethod` for:
   - Admin account deployment
   - Our FPC deployment
   - Fee juice bridging/claiming

2. After our FPC is deployed and funded:
   - All subsequent operations use `ObsidionFeeJuicePaymentMethod`

---

## Files to Modify

### 1. `packages/backend/fees/src/ObsidionWalletBackend.ts`

**Current Issues:**
- Line 11: Imports `SponsoredFeePaymentMethod` (no longer needed for default options)
- Line 76-97: `getDefaultSendOptions` should only use `ObsidionFeeJuicePaymentMethod`

**Changes:**

```typescript
// Remove SponsoredFeePaymentMethod from imports (line 11)
// Before:
import { FeePaymentMethod, SponsoredFeePaymentMethod } from "@aztec/aztec.js/fee"

// After:
import { FeePaymentMethod } from "@aztec/aztec.js/fee"
```

```typescript
// Simplify getDefaultSendOptions (lines 76-97)
override async getDefaultSendOptions(from: AztecAddress): Promise<SendInteractionOptions> {
  if (!this.ownSponsorFPCAddress) {
    // Bootstrap phase - our FPC not deployed yet
    // Caller must explicitly pass fee payment method (Aztec's SponsoredFPC)
    throw new Error(
      "Own Sponsor FPC address not set. During bootstrap, pass fee payment method explicitly " +
      "using Aztec's SponsoredFeePaymentMethod."
    )
  }

  const gasSettings = GasSettings.default({
    maxFeesPerGas: await this.node.getCurrentBaseFees(),
  })
  
  return {
    from,
    fee: {
      paymentMethod: new ObsidionFeeJuicePaymentMethod(this.ownSponsorFPCAddress, gasSettings),
    },
  }
}
```

---

### 2. `packages/backend/src/deploy.ts`

**Changes:**

#### A. Remove sandbox skip condition (lines 532-536)

```typescript
// Before:
const shouldDeployOurFPC = shouldDeploy("sponsorFPC", options) && 
  (network !== "sandbox" || options.includes?.includes("sponsorFPC"))

// After:
const shouldDeployOurFPC = shouldDeploy("sponsorFPC", options)
```

#### B. Fix `setupFeePaymentMethod` (lines 223-268)

Remove the logic that tries to use our FPC with `SponsoredFeePaymentMethod`.
Only return Aztec's `SponsoredFeePaymentMethod` for bootstrap.

```typescript
async function setupFeePaymentMethod(
  wallet: ObsidionWalletBackend,
  fpcDeployer: FPCDeployer,
  contractService: ContractService,
  options: DeployOptions,
): Promise<FeePaymentMethod | undefined> {
  // Check if our FPC already exists and is funded
  const existingOurFPC = await contractService.getContractAddress(
    DEFAULT_CONTRACTS.sponsorFPC,
  )
  
  if (existingOurFPC) {
    console.log(`Using existing Sponsored FPC from registry: ${existingOurFPC}`)
    
    try {
      const artifact = await contractService.getArtifactForContract(
        DEFAULT_CONTRACTS.sponsorFPC,
      )
      const instance = await wallet.node.getContract(existingOurFPC)
      if (instance) {
        await wallet.pxe.registerContract({ instance, artifact })
        wallet.setOwnSponsorFPCAddress(existingOurFPC)
        
        // Use ObsidionFeeJuicePaymentMethod for our FPC
        const gasSettings = GasSettings.default({
          maxFeesPerGas: await wallet.node.getCurrentBaseFees(),
        })
        return new ObsidionFeeJuicePaymentMethod(existingOurFPC, gasSettings)
      }
    } catch (error) {
      console.warn(`Could not register existing FPC, will use Aztec's FPC for bootstrap`)
    }
  }

  // Bootstrap: Use Aztec's Sponsored FPC
  // NOTE: Do NOT set wallet.setOwnSponsorFPCAddress here
  console.log("No existing FPC found, using Aztec's Sponsored FPC for bootstrap...")
  const paymentMethod = await fpcDeployer.registerAndGetExistingSponsoredFPC()
  
  return paymentMethod
}
```

#### C. Fix post-FPC-deployment logic (lines 581-583)

```typescript
// Before (WRONG):
wallet.setOwnSponsorFPCAddress(ourFPC.address)
feePaymentMethod = new SponsoredFeePaymentMethod(ourFPC.address)

// After (CORRECT):
wallet.setOwnSponsorFPCAddress(ourFPC.address)
const gasSettings = GasSettings.default({
  maxFeesPerGas: await wallet.node.getCurrentBaseFees(),
})
feePaymentMethod = new ObsidionFeeJuicePaymentMethod(ourFPC.address, gasSettings)
```

#### D. Add import for `ObsidionFeeJuicePaymentMethod`

```typescript
// At top of file, add:
import { ObsidionFeeJuicePaymentMethod } from "@obsidion/sdk"
```

---

### 3. `packages/backend/fees/src/FPCDeployer.ts` (No changes needed)

**How Bootstrap Works:**

The method `registerAndGetExistingSponsoredFPC()` already correctly handles getting Aztec's FPC:

```typescript
// FPCDeployer.ts lines 235-248
async registerAndGetExistingSponsoredFPC(): Promise<SponsoredFeePaymentMethod> {
  const existingSponsoredFPCInstance = await getSponsoredFPCInstance()
  await this.wallet.pxe.registerContract({
    instance: existingSponsoredFPCInstance,
    artifact: SponsoredFPCContractArtifact,
  })
  
  const paymentMethod = await getSponsoredFeePaymentMethod(this.wallet.pxe)
  return paymentMethod
}
```

This is called in `deploy.ts` line 258 when no existing FPC is found:
```typescript
const paymentMethod = await fpcDeployer.registerAndGetExistingSponsoredFPC()
```

**No changes needed** - this correctly returns Aztec's `SponsoredFeePaymentMethod` for bootstrap.

---

### 4. `packages/backend/fees/src/FPCManager.ts` (Optional)

**Optional Simplification:**

The `deploySponsoredFPCWithFunding` method already handles both sandbox and testnet via `isSandbox` flag. No changes strictly required, but consider:

- Update JSDoc comments to reflect that sandbox now always deploys our FPC
- Remove any conditional logic that assumes sandbox uses Aztec's FPC

---

### Out of Scope

- `packages/backend/auto-shielder/app.ts` - Will be updated separately

---

## Side Effects & Simplifications

### 1. Remove Conditional Logic
- No more `network !== "sandbox"` checks for FPC deployment
- No more dynamic switching between payment method classes

### 2. Simplified Error Messages
- `getDefaultSendOptions` can give clear error: "Our FPC not set, pass fee payment explicitly"
- No ambiguous fallback behavior

### 3. Frontend Compatibility
- `ObsidionWallet.createSponsoredFeePaymentMethod` already uses `ObsidionFeeJuicePaymentMethod`
- Will just work once `DEFAULT_CONTRACTS.sponsorFPC` points to our deployed FPC

### 4. Registry Consistency
- Both sandbox and testnet registries will have our FPC address under `sponsorFPC`
- No special cases in frontend code

---

## Testing Plan

### 1. Sandbox Deployment
```bash
cd packages/backend
pnpm run:deploy -n sandbox --version 0.7.0
```

**Verify:**
- Our SponsorFPC is deployed
- Fee juice is bridged to our FPC
- Subsequent contract deployments use our FPC

### 2. Testnet Deployment
```bash
export L1_PRIVATE_KEY="your-sepolia-key"
pnpm run:deploy -n testnet --version 0.7.0
```

**Verify:**
- Same flow as sandbox
- No `0x23d77f89` selector errors

### 3. Frontend Integration
- Start wallet-web with sandbox
- Verify transactions use our FPC without manual fee payment

---

## Migration Notes

### Existing Deployments
- **Sandbox**: Need to redeploy with `--forceRedeploy` to get our FPC
- **Testnet 0.7.0**: Already has our FPC deployed (after previous fix), just need code update

### Registry Update
After sandbox redeployment, update `deployed-contracts.json`:
- Add `sponsorFPC` entry for sandbox version

---

## Summary of Changes

| File | Change | Priority |
|------|--------|----------|
| `ObsidionWalletBackend.ts` | Remove `SponsoredFeePaymentMethod` from default options, throw on no FPC | 🔴 High |
| `deploy.ts` | Remove sandbox skip, fix payment method class after FPC deployment | 🔴 High |
| `FPCDeployer.ts` | No changes - already correct for bootstrap | ✅ Done |
| `FPCManager.ts` | (Optional) Update comments | 🟢 Low |

**Lines of code changed:** ~30-40 lines  
**Complexity reduction:** Significant - one payment method class instead of two

---

## Quick Reference: Before vs After

### Before (Broken)
```
Sandbox:  Aztec's FPC → SponsoredFeePaymentMethod
Testnet:  Our FPC    → SponsoredFeePaymentMethod ❌ WRONG CLASS!
```

### After (Fixed)
```
Sandbox:  Our FPC → ObsidionFeeJuicePaymentMethod ✅
Testnet:  Our FPC → ObsidionFeeJuicePaymentMethod ✅
Bootstrap: Aztec's FPC → SponsoredFeePaymentMethod (only for initial ops)
```
