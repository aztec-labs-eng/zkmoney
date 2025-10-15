# Mobile Modifications Documentation

This document outlines all modifications made to the simulator package and its dependencies to
enable React Native mobile support.

**Last Updated:** October 15, 2025

---

## Overview

The simulator package has been adapted to work in React Native environments by:

1. Adding missing type exports to the `acvm_rn_js` package
2. Fixing type mismatches between the original WASM-based ACVM and the native React Native
   implementation
3. Resolving Node.js-specific API usage that doesn't work in React Native

---

## 1. Package: `acvm_rn_js`

**File:** `packages/mobile/acvm_rn_js/src/index.ts`

### Changes Made

#### Added Type Exports (for compatibility with `@noir-lang/acvm_js`)

```typescript
// New exports added:
export type ForeignCallInput = string[]
export type ForeignCallOutput = string | string[]
export type ForeignCallHandler = (
  name: string,
  inputs: ForeignCallInput[],
) => Promise<ForeignCallOutput[]>

export type RawAssertionPayload = {
  selector: string
  data: string[]
}

export type ExecutionError = Error & {
  callStack?: string[]
  rawAssertionPayload?: RawAssertionPayload
  acirFunctionId?: number
  brilligFunctionId?: number
}
```

**Rationale:** The simulator imports these types from `@aztec/noir-acvm_js`, which is aliased to
`acvm_rn_js` in the mobile environment. These types were missing and causing compilation errors.

#### Added `executeCircuit()` Function

```typescript
export async function executeCircuit(
  program: Uint8Array,
  initialWitness: Map<number, string>,
  foreignCallHandler: ForeignCallHandler,
): Promise<Map<number, string>>
```

**Rationale:** This is a high-level wrapper function that the WASM version of ACVM provides. It
handles the foreign call loop internally, making it easier to use than the lower-level
`beginExecuteUserCircuit`/`resumeExecuteUserCircuit` pattern.

#### Added Default Export

```typescript
export default async function initACVM() {
  // No-op for React Native - native module is always available
  return Promise.resolve()
}
```

**Rationale:** The WASM version requires initialization. While React Native doesn't need this
(native module is always ready), we provide it for API compatibility.

---

## 2. Package: `simulator`

### 2.1 Common Errors Module

**File:** `packages/mobile/simulator/src/common/errors.ts`

#### Type Definition Change

**Before:**

```typescript
export type RawAssertionPayload = string | Uint8Array | undefined
```

**After:**

```typescript
// Match the RawAssertionPayload type from @noir-lang/acvm_js
export type RawAssertionPayload = {
  selector: string
  data: string[]
}
```

**Rationale:** The original type was a simplified placeholder. The actual ACVM_JS API uses a
structured object with `selector` and `data` fields. This change ensures type compatibility with the
error handling system.

**Impact:** The `resolveAssertionMessage()` function now receives the correct type, and the
`abiDecodeError()` function can properly decode error payloads.

---

### 2.2 Native ACVM Simulator

**File:** `packages/mobile/simulator/src/native/NativeACVMSimulator.ts`

#### Buffer to Uint8Array Conversion Fix

**Before:**

```typescript
const acirBytes = Buffer.from(artifact.bytecode, "base64")
```

**After:**

```typescript
const bytecodeStr = artifact.bytecode as unknown as string
const buffer = Buffer.from(bytecodeStr, "base64")
const acirBytes = new Uint8Array(buffer)
```

**Rationale:**

- TypeScript was incorrectly inferring `artifact.bytecode` as a Buffer type
- The actual runtime value is a base64-encoded string
- The native module expects a `Uint8Array`, not a `Buffer`
- Direct conversion from Buffer to Uint8Array was causing type errors

#### Oracle Callback Handling

**Added in `executeUserCircuit()`:**

```typescript
while (!res.done) {
  const responses: ForeignCallOutput[] = []
  for (const request of res.requests) {
    const oracleFunc = callback[request.name]
    if (!oracleFunc) {
      throw new Error(`Oracle function ${request.name} not found`)
    }
    const result = await oracleFunc(...(request.args as any))
    responses.push(...result)
  }
  res = await resumeExecuteUserCircuit(res.token, responses as any)
}
```

**Rationale:**

- The native ACVM uses a pause/resume pattern for foreign calls
- `ACIRCallback` is a Record of oracle functions
- We need to map oracle requests to the appropriate callback functions
- Results are collected and sent back to resume execution

#### Return Witness Conversion

```typescript
return {
  partialWitness: new Map(res.partialWitness),
  returnWitness: new Map(res.returnWitness.map((val, idx) => [idx, val.toString()])),
}
```

**Rationale:**

- Native module returns `returnWitness` as a number array
- Simulator expects it as a `Map<number, string>`
- We convert by creating index-value pairs

---

### 2.3 Circuit Recorder

**File:** `packages/mobile/simulator/src/private/circuit_recording/circuit_recorder.ts`

#### Import Changes

**Before:**

```typescript
import type { ForeignCallHandler, ForeignCallInput, ForeignCallOutput } from "@aztec/noir-acvm_js"
```

**After:**

```typescript
// Internal types for circuit recording - different from the low-level ACVM types
type ForeignCallInput = { name: string; args: any[] }
type ForeignCallOutput = any[]
type ForeignCallHandler = (name: string, inputs: ForeignCallInput[]) => Promise<ForeignCallOutput[]>
```

**Rationale:**

- There are TWO different `ForeignCallInput` types in the codebase:
  1. **ACVM low-level type:** `string[]` (hex-encoded field elements)
  2. **Simulator internal type:** `{ name: string; args: any[] }` (structured oracle calls)
- The circuit recorder uses the internal simulator types, not the ACVM types
- Importing from `acvm_js` was causing type conflicts
- We define the types locally to avoid confusion

**Type Differences Explained:**

| Context                | ForeignCallInput                | Usage                                          |
| ---------------------- | ------------------------------- | ---------------------------------------------- |
| ACVM (low-level)       | `string[]`                      | Raw hex-encoded inputs to ACVM foreign calls   |
| Simulator (high-level) | `{ name: string; args: any[] }` | Structured oracle call with name and arguments |

---

## 3. Type System Architecture

### Type Flow Diagram

```
┌─────────────────────────────────────────────────────────────┐
│                    User Circuit Execution                    │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│              ACIRCallback (Simulator Types)                  │
│  Record<string, (...args: ForeignCallInput[]) => Promise>   │
│  where ForeignCallInput = { name: string; args: any[] }      │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│            NativeACVMSimulator (Conversion Layer)            │
│  Converts between simulator types and native module types    │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│              acvm_rn_js (Native Module API)                  │
│  OracleRequest = { name: string; args: string[][] }          │
│  ForeignCallInput = string[] (ACVM low-level type)           │
└─────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────┐
│                React Native Native Module                    │
│                    (Swift/Rust Bridge)                       │
└─────────────────────────────────────────────────────────────┘
```

---

## 4. Key Differences: WASM vs Native Implementation

| Aspect              | WASM (@noir-lang/acvm_js)                       | Native (acvm_rn_js)                                                                  |
| ------------------- | ----------------------------------------------- | ------------------------------------------------------------------------------------ |
| **Initialization**  | Requires `initACVM()`                           | No initialization needed                                                             |
| **Execution Model** | Single `executeCircuit()` call                  | Pause/resume pattern with `beginExecuteUserCircuit()` / `resumeExecuteUserCircuit()` |
| **Foreign Calls**   | Handled internally                              | Exposed as requests that must be resolved externally                                 |
| **Bytecode Format** | Accepts `Uint8Array` or `Buffer`                | Requires `Uint8Array`                                                                |
| **Witness Format**  | `Map<number, string>`                           | Array of `[number, string]` tuples (converted to Map)                                |
| **Error Handling**  | Throws `ExecutionError` with structured payload | Returns error object in response                                                     |

---

## 5. Testing Considerations

### What to Test

1. **Type Compatibility**

   - Ensure all imports from `@aztec/noir-acvm_js` resolve correctly
   - Verify `RawAssertionPayload` structure matches in error cases

2. **Bytecode Handling**

   - Test with various base64-encoded circuit bytecodes
   - Verify Buffer to Uint8Array conversion works correctly

3. **Oracle Callbacks**

   - Test circuits with multiple oracle calls
   - Verify nested circuit calls (via `privateCallPrivateFunction`)
   - Test error handling in oracle callbacks

4. **Return Witness**
   - Verify return witness is correctly converted from array to Map
   - Test with circuits that have multiple return values

### Known Limitations

1. **No WASM Fallback:** The mobile build completely removes WASM support. Code paths that try to
   use WASM will throw errors.

2. **Protocol Circuit Callbacks:** Protocol circuits ignore the `callback` parameter since they're
   not expected to make oracle calls.

3. **Type Assertions:** Some conversions use `as unknown as string` due to TypeScript's inability to
   properly infer artifact types. This is safe at runtime but bypasses compile-time checks.

---

## 6. Future Improvements

### Potential Enhancements

1. **Unified Type Definitions**

   - Create a shared types package that both WASM and native implementations use
   - Eliminate duplicate type definitions

2. **Better Error Messages**

   - Add more context to oracle callback errors
   - Include circuit name and function name in error messages

3. **Performance Monitoring**

   - Add timing metrics for native module calls
   - Track oracle callback performance

4. **Type Safety**
   - Remove `as any` type assertions where possible
   - Create proper type guards for artifact bytecode

---

## 7. Migration Guide

### If Updating from Original Aztec Packages

If you're syncing with upstream Aztec packages, be aware of these modifications:

1. **Don't overwrite `acvm_rn_js/src/index.ts`** - It has custom exports
2. **Preserve type changes in `simulator/src/common/errors.ts`**
3. **Keep `NativeACVMSimulator.ts` modifications** - They're mobile-specific
4. **Circuit recorder type definitions** - Keep local type definitions

### Adding New Oracle Functions

When adding new oracle functions:

1. Add to `ACIRCallback` type in `simulator/src/private/acvm/acvm.ts`
2. Ensure the function signature matches:
   `(...args: ForeignCallInput[]) => Promise<ForeignCallOutput[]>`
3. The native simulator will automatically handle the conversion

---

## 8. Troubleshooting

### Common Issues

#### "ExecutionError not exported"

**Solution:** Ensure `acvm_rn_js` is built: `cd packages/mobile/acvm_rn_js && pnpm build`

#### "Buffer is not assignable to Uint8Array"

**Solution:** Use the conversion pattern: `new Uint8Array(buffer)` instead of direct assignment

#### "Oracle function not found"

**Solution:** Verify the oracle name matches exactly (case-sensitive) and is registered in the
callback object

#### Type mismatch in `RawAssertionPayload`

**Solution:** Ensure you're using the structured type `{ selector: string; data: string[] }`, not
the old union type

---

## 9. Related Files

### Modified Files

- `packages/mobile/acvm_rn_js/src/index.ts`
- `packages/mobile/simulator/src/common/errors.ts`
- `packages/mobile/simulator/src/native/NativeACVMSimulator.ts`
- `packages/mobile/simulator/src/private/circuit_recording/circuit_recorder.ts`

### Key Dependencies

- `@aztec/noir-acvm_js` → aliased to `acvm_rn_js` in mobile builds
- `@aztec/noir-noirc_abi` → Used for error decoding
- `@aztec/stdlib` → Provides artifact and ABI types

---

## 10. Contact & Support

For questions about these modifications:

- Check the inline code comments for specific implementation details
- Review the type definitions in `acvm_rn_js/src/index.ts`
- Compare with the original `@noir-lang/acvm_js` API documentation

**Note:** These modifications are specific to the mobile (React Native) build and should not be
applied to web or Node.js builds.
