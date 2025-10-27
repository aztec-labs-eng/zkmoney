# Debug Logging Changes for Map Type Issue

## Problem

Error: `input.entries is not a function` occurring during `getFaucet` execution.

## Changes Made

### 1. Added Debug Logging to Track Map Type

#### `/packages/mobile/simulator/src/native/NativeACVMSimulator.ts`

- **Line 24-32**: Added type check logging in `executeProtocolCircuit`
- **Line 52-61**: Added type check logging in `executeUserCircuit`
- **Line 83-119**: Commented out noisy logs, kept only essential success message

**What we're checking:**

- Is the input a `Map` instance?
- Is it an array or plain object?
- What's the constructor name?
- Does it have `.entries()` method?
- Sample of the data structure

#### `/packages/mobile/simulator/src/private/acvm/deserialize.ts`

- **Line 46-55**: Added type check logging in `witnessMapToFields`
- **Line 58-72**: Commented out noisy per-key logs

**What we're checking:**

- Same type checks as above
- Verifies the witness Map before calling `.keys()` and `.get()`

#### `/packages/mobile/pxe/src/contract_function_simulator/contract_function_simulator.ts`

- **Line 258-265**: Added type check for initial witness from `toACVMWitness`
- **Line 282-299**: Commented out noisy execution result logs

**What we're checking:**

- Verifies that `toACVMWitness(0, call.args)` returns a proper Map
- Shows sample entries from the Map

#### `/packages/mobile/pxe/src/contract_function_simulator/oracle/private_execution.ts`

- **Line 59-65**: Added type check for initial witness from `getInitialWitness`
- **Line 68-93**: Commented out noisy logs, kept essential success message

**What we're checking:**

- Verifies the witness Map from `privateExecutionOracle.getInitialWitness(artifact)`

### 2. Commented Out Noisy Logs

The following logs were commented out to reduce noise:

- `[NativeACVMSimulator] Raw result from native`
- `[NativeACVMSimulator] Partial witness map size`
- `[NativeACVMSimulator] Looking up witness index`
- `[NativeACVMSimulator] Return witness map`
- `[witnessMapToFields] Converting witness map with N keys`
- `[witnessMapToFields] Key X -> value`
- `[ContractFunctionSimulator] ACIR execution result`
- `[ContractFunctionSimulator] Return witness fields`
- `[ContractFunctionSimulator] About to decode from ABI`
- `[private_execution] Executing ${functionName}`
- `[private_execution] Execution completed in Xms` (detailed version)

### 3. Kept Essential Logs

These logs remain active for tracking execution flow:

- `[NativeACVMSimulator] ✅ Execution complete` (with sizes)
- `[witnessMapToFields] ✅ Converted N fields`
- `[ContractFunctionSimulator] ✅ Successfully decoded`
- `[private_execution] ✅ Execution completed in Xms for ${functionName}`

## How to Test

1. Run the app: `cd packages/mobile/wallet-mobile && pnpm ios`
2. Trigger the `getFaucet` function
3. Look for the debug logs with `Input type check` in the output
4. The logs will show exactly where the Map is being converted to a non-Map object

## Expected Debug Output

When the error occurs, you should see logs like:

```
[ContractFunctionSimulator] Initial witness type check: {
  isMap: true,
  isArray: false,
  constructor: 'Map',
  size: 5,
  sampleEntries: [[0, '0x...'], [1, '0x...'], [2, '0x...']]
}

[NativeACVMSimulator.executeUserCircuit] Input type check: {
  isMap: false,  // <-- THIS WOULD INDICATE THE PROBLEM
  isArray: true,
  constructor: 'Array',
  hasEntriesMethod: false,
  ...
}
```

## Next Steps

Once we identify where the Map is being converted:

1. Add defensive Map reconstruction at that point
2. Or fix the serialization/deserialization that's causing the conversion
3. Remove the debug logs once the issue is resolved

## Files Modified

- `/packages/mobile/simulator/src/native/NativeACVMSimulator.ts`
- `/packages/mobile/simulator/src/private/acvm/deserialize.ts`
- `/packages/mobile/pxe/src/contract_function_simulator/contract_function_simulator.ts`
- `/packages/mobile/pxe/src/contract_function_simulator/oracle/private_execution.ts`

All changes are backward compatible and only add logging - no functional changes.
