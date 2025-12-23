## Recovery module (post-v1 follow-ups)

This doc captures contract-side hardening + cleanup ideas discovered while implementing the TS
recovery SDK layer.

### Invariants / safety checks

- [ ] Add a clearer invariant that the recovery module is enabled on the account before processing:
  - module-side: `assert_enabled_on_account(account)` (view/public), or
  - account-side: `assert_recovery_module_enabled(module_address)` (private/public)
- [ ] Make `is_recovery_executable` return an explicit module address so the account can validate
      the response:
  - suggested return: `(bool, new_authmod_address, recovery_module_address)`

### Selector constants + routing

- [ ] `contracts/account/src/recovery_payload.nr` currently uses placeholder selectors (`0`). Decide
      and implement one of:
  - keep fixed selectors and maintain them via script/CI check, or
  - refactor recovery payload routing to use `FunctionCall.function_selector` so selectors come from
    calldata.

### Recovery auth witness layout correctness (CRITICAL)

- [ ] **BUG**: `contracts/authenticators/recovery/src/recovery_authwit.nr` has all witness index
      constants set to `0`:

  ```noir
  pub global RECOVERY_INDEX_INDEX: u32 = 0;
  pub global RECOVERY_MODULE_ADDRESS_INDEX: u32 = 0;
  pub global RECOVERY_PARAM_CAPSULE_SLOT_INDEX: u32 = 0;
  ```

  This means `RecoveryParam::deserialize` reads all 3 values from the same array position.

  **Fix**: Update indices to distinct values:

  ```noir
  pub global RECOVERY_MODULE_ADDRESS_INDEX: u32 = 0;
  pub global RECOVERY_INDEX_INDEX: u32 = 1;
  pub global RECOVERY_PARAM_CAPSULE_SLOT_INDEX: u32 = 2;
  ```

  The TS SDK (`MpkJwtRecoveryMethod.ts`) already uses the correct indices (0, 1, 2).

- [ ] `mpk_with_salt_preimage` capsule is typed as `[u32; 1]` in Noir but TS sends `[Fr]`. Verify
      the encoding is compatible or fix the Noir type to `[Field; 1]`.

### outer_hash circularity

- [ ] The current design has a circular dependency:

  1. `outer_hash` should equal `RecoveryPayload.hash()`
  2. But we need `outer_hash` to build the `propose_recovery(outer_hash)` call
  3. And we need that call to build the `RecoveryPayload`

  Options:

  - Remove `outer_hash` from the payload-hash domain
  - Make `propose_recovery` derive `outer_hash` from tx context (not calldata)
  - Define `outer_hash` as a different commitment independent of payload encoding

### UX / operational requirements

- [ ] Document exactly when the account must be publicly published (class/instance) to allow
      recovery flows that touch public state.

---

## Architectural improvements (SDK)

These were identified during implementation review and deferred from v1.

### Base Recovery Service Class

Mirror the authenticator pattern (`ObsidionAuthenticatorBase`) for recovery services:

```typescript
// src/obsidion/recovery/BaseRecoveryModuleService.ts
export abstract class BaseRecoveryModuleService<TMethod extends IRecoveryMethod> {
  protected moduleAddress: AztecAddress | undefined
  protected moduleContract: unknown
  protected abstract method: TMethod

  constructor(
    protected wallet: ObsidionWallet,
    protected deployer: BaseAccount,
    moduleAddress?: AztecAddress,
  ) { ... }

  abstract deployModule(...): Promise<unknown>
  abstract getModuleContract(): Promise<unknown>

  // Common functionality
  async getLatestRecoveryIndex(account: AztecAddress): Promise<Fr> { ... }

  // Template method for building tx requests
  protected async buildRecoveryTxRequest(
    entrypointType: "propose" | "execute",
    params: CommonRecoveryTxParams,
  ): Promise<TxExecutionRequest> { ... }
}
```

### Interface Generic Consistency

The `IRecoveryMethod<TProposeInputs>` generic isn't used in `buildInstallArgs`. Consider:

```typescript
export interface IRecoveryMethod<
  TProposeInputs = unknown,
  TInstallInputs = RecoveryInstallArgs,  // NEW: method-specific install inputs
> {
  buildInstallArgs(args: TInstallInputs): RecoveryInstallArgs
  buildProposeArtifacts(params: { ... } & TProposeInputs): Promise<RecoveryMethodArtifacts>
}
```

Or rename `buildInstallArgs` to `validateInstallArgs` to clarify its purpose.

### Extract ABI Types from Artifacts

Instead of manually maintaining `JWT_INPUT_ABI_TYPE`, consider extracting it from the compiled
artifact:

```typescript
// src/email/JwtAbiTypes.ts
import { MpkJwtRecoveryModuleContract } from "../artifacts/MpkJwtRecoveryModule.js"

export const JWT_INPUT_TYPE = extractStructType(
  MpkJwtRecoveryModuleContract.artifact,
  "jwt::verifyJwt::JWTInput",
)
```

This keeps TS in sync with Noir automatically after artifact regeneration.

### Recovery Flow State Machine

Consider a state machine pattern for the recovery lifecycle:

```typescript
type RecoveryState =
  | { status: "not_installed" }
  | { status: "installed"; index: Fr; installedAt: number }
  | { status: "proposed"; index: Fr; proposedAt: number; executableAt: number }
  | { status: "executed"; index: Fr }
  | { status: "expired"; index: Fr }

class RecoveryStateTracker {
  async getState(account: AztecAddress): Promise<RecoveryState>
  async canPropose(account: AztecAddress): Promise<boolean>
  async canExecute(account: AztecAddress): Promise<boolean>
}
```

This makes the UX layer easier to build (show appropriate UI based on state).
