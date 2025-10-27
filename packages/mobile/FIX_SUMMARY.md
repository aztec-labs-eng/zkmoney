# Complete Fix Summary: "input.entries is not a function" Error

## 🎯 Problem Identified

The error occurred because `executeProtocolCircuit` was receiving an **unresolved Promise** instead of a `WitnessMap`.

## 🔍 How We Found It

Added debug logging that revealed:
```
[NativeACVMSimulator.executeProtocolCircuit] Input type check: {
  "constructor": "Promise",  // <-- Smoking gun!
  "isMap": false
}
```

## 🛠️ Root Cause

When we replaced `@aztec/noir-noirc_abi` (WASM, synchronous) with `noirc_abi_rn` (React Native native module, **asynchronous**), the `abiEncode` function became async.

This cascaded to all witness conversion functions:
- `convertPrivateKernelInitInputsToWitnessMapWithAbi`
- `convertHidingKernelPublicInputsToWitnessMapWithAbi`
- All other `convert*ToWitnessMap*` functions

These now return `Promise<WitnessMap>` instead of `WitnessMap`.

## ✅ Solution Applied

Added `await` to all calls to `convertInputs` / `convertInput` functions in:

1. **`bb_private_kernel_prover.ts`**
   - `simulateCircuitOutput`: `const witnessMap = await convertInputs(...)`
   - `generateCircuitOutput`: `const witnessMap = await convertInputs(...)`

2. **`bb_prover.ts`**
   - `generateProofWithBB`: `const inputWitness = await convertInput(...)`

3. **`test_circuit_prover.ts`**
   - `simulate`: `const witnessMap = await convertInput(...)`

Also updated type signatures to accept both sync and async:
```typescript
convertInputs: (inputs: I, abi: Abi) => WitnessMap | Promise<WitnessMap>
```

## 📦 Files Modified

### Core Fixes
- `/packages/mobile/bb-prover/src/prover/client/bb_private_kernel_prover.ts`
- `/packages/mobile/bb-prover/src/prover/server/bb_prover.ts`
- `/packages/mobile/bb-prover/src/test/test_circuit_prover.ts`

### Debug Logging Added
- `/packages/mobile/simulator/src/native/NativeACVMSimulator.ts`
- `/packages/mobile/simulator/src/private/acvm/deserialize.ts`
- `/packages/mobile/pxe/src/contract_function_simulator/contract_function_simulator.ts`
- `/packages/mobile/pxe/src/contract_function_simulator/oracle/private_execution.ts`

## 🧪 Testing

Run the app and trigger `getFaucet`. You should now see:

```
[NativeACVMSimulator.executeProtocolCircuit] Input type check: {
  "constructor": "Map",  // ✅ Fixed!
  "isMap": true,
  "hasEntriesMethod": true
}
```

And the execution should complete successfully without the "input.entries is not a function" error.

## 📝 Next Steps

1. ✅ Test the fix with `getFaucet`
2. ✅ Verify all circuit executions work
3. 🔄 (Optional) Remove debug logging once confirmed working
4. 🔄 (Optional) Add similar fixes to any other packages that might have the same issue

## 💡 Key Takeaway

**When replacing synchronous APIs with asynchronous ones, all call sites must be updated to handle Promises.**

The debug logging approach was crucial - it immediately showed us the exact type being passed, making the root cause obvious.

