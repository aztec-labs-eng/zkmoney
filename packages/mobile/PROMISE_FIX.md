# Fix for "input.entries is not a function" Error

## Root Cause

The error was caused by passing an **unresolved Promise** to `executeProtocolCircuit` instead of a
`WitnessMap`.

### Debug Output That Revealed the Issue

```
[NativeACVMSimulator.executeProtocolCircuit] Input type check: {
  "constructor": "Promise",  // <-- THE PROBLEM!
  "hasEntriesMethod": false,
  "isArray": false,
  "isMap": false,
  "isObject": true,
  "keys": "NOT A MAP"
}
```

## Why This Happened

When we replaced `@aztec/noir-noirc_abi` (WASM) with our new native module `noirc_abi_rn`, the
`abiEncode` function became **asynchronous** because it needs to call the native module via React
Native's bridge.

This made all the witness conversion functions (like
`convertPrivateKernelInitInputsToWitnessMapWithAbi`) return `Promise<WitnessMap>` instead of
`WitnessMap`.

However, the code in `bb_private_kernel_prover.ts` and `bb_prover.ts` was calling these functions
**without awaiting** them:

```typescript
// ❌ BEFORE (Wrong - returns Promise)
const witnessMap = convertInputs(inputs, compiledCircuit.abi)

// ✅ AFTER (Correct - awaits the Promise)
const witnessMap = await convertInputs(inputs, compiledCircuit.abi)
```

## Files Fixed

### 1. `/packages/mobile/bb-prover/src/prover/client/bb_private_kernel_prover.ts`

**Changes:**

- Updated `simulateCircuitOutput` method:
  - Changed parameter type:
    `convertInputs: (inputs: I, abi: Abi) => WitnessMap | Promise<WitnessMap>`
  - Added `await`: `const witnessMap = await convertInputs(inputs, compiledCircuit.abi);`

- Updated `generateCircuitOutput` method:
  - Changed parameter type:
    `convertInputs: (inputs: I, abi: Abi) => WitnessMap | Promise<WitnessMap>`
  - Added `await`: `const witnessMap = await convertInputs(inputs, compiledCircuit.abi);`

### 2. `/packages/mobile/bb-prover/src/prover/server/bb_prover.ts`

**Changes:**

- Updated `generateProofWithBB` method:
  - Changed parameter type: `convertInput: (input: Input) => WitnessMap | Promise<WitnessMap>`
  - Added `await`: `const inputWitness = await convertInput(input);`

### 3. `/packages/mobile/bb-prover/src/test/test_circuit_prover.ts`

**Changes:**

- Updated `simulate` method:
  - Changed parameter type:
    `convertInput: (input: CircuitInputType) => WitnessMap | Promise<WitnessMap>`
  - Added `await`: `const witnessMap = await convertInput(input);`

## Type Safety

The parameter types were updated to accept **both** synchronous and asynchronous converters:

```typescript
convertInputs: (inputs: I, abi: Abi) => WitnessMap | Promise<WitnessMap>
```

This ensures:

1. ✅ Works with the new async `noirc_abi_rn` native module
2. ✅ Backward compatible if any synchronous converters exist
3. ✅ Type-safe - TypeScript will enforce proper usage

## Impact

This fix resolves the error for:

- ✅ Protocol circuit execution (kernel circuits)
- ✅ Private function execution
- ✅ Utility function execution
- ✅ All witness generation flows

## Testing

After this fix, the `getFaucet` function and all other circuit executions should work correctly. The
debug logs will now show:

```
[NativeACVMSimulator.executeProtocolCircuit] Input type check: {
  "constructor": "Map",  // ✅ Correct!
  "hasEntriesMethod": true,
  "isArray": false,
  "isMap": true,
  "isObject": true,
  "keys": [0, 1, 2, 3, 4]
}
```

## Lesson Learned

When replacing a synchronous API (WASM) with an asynchronous one (React Native native module), **all
call sites must be updated to await the Promise**. This is especially important for functions that
are passed as callbacks or parameters.

The debug logging we added was crucial in identifying that the issue was an unresolved Promise, not
a data structure problem.
