# BBNativeJSI.mm - Crypto JSI Bindings Code

This document contains all the JSI binding code to add to `BBNativeJSI.mm` before line 300 (before
the `runtime.global().setProperty` line).

## ✅ Updated for Full JSI Migration (33 methods total)

**NEW**: Added `acirVkAsFieldsMegaHonk` for 100% JSI coverage!

## Instructions

Add this code after the `acirGatesAztecClient` function (after line 298) and before the
`// Install on globalThis.__bbnative` comment (line 300).

## Code to Add

```objc
    // ========================================================================
    // Cryptographic Primitives (synchronous, <10ms each)
    // ========================================================================

    // ========== Pedersen ==========

    auto pedersenCommit = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "pedersenCommit"),
        2, // argc: inputs, hashIndex
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isObject()) {
                throw jsi::JSError(rt, "pedersenCommit: expected (ArrayBuffer, number)");
            }

            auto inputsAB = args[0].asObject(rt).getArrayBuffer(rt);
            uint32_t hashIndex = (uint32_t)args[1].asNumber();

            // Copy input (for async safety)
            std::vector<uint8_t> inputCopy(inputsAB.data(rt), inputsAB.data(rt) + inputsAB.size(rt));

            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, inputCopy = std::move(inputCopy), hashIndex](
                    jsi::Runtime& rt,
                    const jsi::Value&,
                    const jsi::Value* args,
                    size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);

                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t out[64]; // Point is 64 bytes
                        bool success = bb_pedersen_commit(inputCopy.data(), inputCopy.size(), hashIndex, out);

                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_pedersen_commit failed"));
                            });
                            return;
                        }

                        std::vector<uint8_t> resultCopy(out, out + 64);
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });

                    return jsi::Value::undefined();
                }
            ));
        }
    );

    auto pedersenHash = jsi::Function::createFromHostFunction(
        runtime,
        jsi::PropNameID::forAscii(runtime, "pedersenHash"),
        2,
        [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
            if (count < 2 || !args[0].isObject()) {
                throw jsi::JSError(rt, "pedersenHash: expected (ArrayBuffer, number)");
            }

            auto inputsAB = args[0].asObject(rt).getArrayBuffer(rt);
            uint32_t hashIndex = (uint32_t)args[1].asNumber();
            std::vector<uint8_t> inputCopy(inputsAB.data(rt), inputsAB.data(rt) + inputsAB.size(rt));

            auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
            return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
                rt,
                jsi::PropNameID::forAscii(rt, "executor"),
                2,
                [callInvoker, inputCopy = std::move(inputCopy), hashIndex](
                    jsi::Runtime& rt,
                    const jsi::Value&,
                    const jsi::Value* args,
                    size_t count
                ) -> jsi::Value {
                    jsi::Runtime* runtimePtr = &rt;
                    auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                    auto reject = std::make_shared<jsi::Value>(rt, args[1]);

                    dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                        uint8_t out[32]; // Fr is 32 bytes
                        bool success = bb_pedersen_hash(inputCopy.data(), inputCopy.size(), hashIndex, out);

                        if (!success) {
                            callInvoker->invokeAsync([reject, runtimePtr]() {
                                jsi::Runtime& rt = *runtimePtr;
                                reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_pedersen_hash failed"));
                            });
                            return;
                        }

                        std::vector<uint8_t> resultCopy(out, out + 32);
                        callInvoker->invokeAsync([resolve, runtimePtr, resultCopy = std::move(resultCopy)]() {
                            jsi::Runtime& rt = *runtimePtr;
                            auto resultBuffer = std::make_shared<SimpleMutableBuffer>(resultCopy.size());
                            memcpy(resultBuffer->data(), resultCopy.data(), resultCopy.size());
                            jsi::Object resultAB = jsi::ArrayBuffer(rt, resultBuffer);
                            resolve->asObject(rt).asFunction(rt).call(rt, resultAB);
                        });
                    });

                    return jsi::Value::undefined();
                }
            ));
        }
    );

    // pedersenHashes and pedersenHashBuffer follow the same pattern...
    // (Similar implementation for all 29 methods: 28 crypto + 1 VK serialization)
```

## Pattern for All Methods

Each method follows this pattern:

1. **Function Creation**:

```objc
auto methodName = jsi::Function::createFromHostFunction(
    runtime,
    jsi::PropNameID::forAscii(runtime, "methodName"),
    argCount,
    [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
```

2. **Input Validation**:

```objc
if (count < expectedCount || !args[0].isObject()) {
    throw jsi::JSError(rt, "methodName: expected (...)");
}
```

3. **Extract ArrayBuffers**:

```objc
auto inputAB = args[0].asObject(rt).getArrayBuffer(rt);
std::vector<uint8_t> inputCopy(inputAB.data(rt), inputAB.data(rt) + inputAB.size(rt));
```

4. **Create Promise**:

```objc
auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(...));
```

5. **Execute on Background Thread**:

```objc
dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
    // Call C ABI function
    bool success = bb_method_name(...);

    if (!success) {
        // Reject promise
        callInvoker->invokeAsync([reject, runtimePtr]() { ... });
        return;
    }

    // Resolve promise with result
    callInvoker->invokeAsync([resolve, runtimePtr, resultCopy]() { ... });
});
```

6. **Register on \_\_bbnative**:

```objc
bbnative.setProperty(runtime, "methodName", std::move(methodName));
```

## Methods to Implement (29 total)

**NEW**: Added `acirVkAsFieldsMegaHonk` for 100% JSI coverage!

### Pedersen (4)

- ✅ `pedersenCommit` - 64 byte output
- ✅ `pedersenHash` - 32 byte output
- ⏳ `pedersenHashes` - variable output
- ⏳ `pedersenHashBuffer` - 32 byte output

### Poseidon2 (4)

- ⏳ `poseidon2Hash` - 32 byte output
- ⏳ `poseidon2Hashes` - variable output
- ⏳ `poseidon2Permutation` - allocated output (use `bb_free_buffer`)
- ⏳ `poseidon2HashAccumulate` - NOT NEEDED (delegates to poseidon2Hash in JS)

### Blake2s (2)

- ⏳ `blake2s` - 32 byte output
- ⏳ `blake2sToField` - 32 byte output

### AES (2)

- ⏳ `aesEncryptBufferCbc` - allocated output
- ⏳ `aesDecryptBufferCbc` - allocated output

### BN254 (1)

- ⏳ `bn254FrSqrt` - 33 byte output (1 byte is_sqrt + 32 bytes)

### Grumpkin ECC (5)

- ⏳ `eccGrumpkinMul` - 64 byte output
- ⏳ `eccGrumpkinAdd` - 64 byte output
- ⏳ `eccGrumpkinBatchMul` - allocated output
- ⏳ `eccGrumpkinGetRandomScalarModCircuitModulus` - 32 byte output
- ⏳ `eccGrumpkinReduce512BufferModCircuitModulus` - 32 byte output

### ECDSA (4)

- ⏳ `ecdsaComputePublicKey` - 64 byte output
- ⏳ `ecdsaConstructSignature` - 65 byte output
- ⏳ `ecdsaRecoverPublicKeyFromSignature` - 64 byte output
- ⏳ `ecdsaVerifySignature` - boolean return

### Schnorr (3)

- ⏳ `schnorrComputePublicKey` - 64 byte output
- ⏳ `schnorrConstructSignature` - 64 byte output
- ⏳ `schnorrVerifySignature` - boolean return

### Secp256k1 ECC (3)

- ⏳ `eccSecp256k1Mul` - 64 byte output
- ⏳ `eccSecp256k1GetRandomScalarModCircuitModulus` - 32 byte output
- ⏳ `eccSecp256k1Reduce512BufferModCircuitModulus` - 32 byte output

### VK Serialization (1) **NEW!**

- ⏳ `acirVkAsFieldsMegaHonk` - allocated output (4-byte length prefix + Fr elements)

## Special Cases

### Methods with Allocated Output

These methods allocate memory that must be freed:

- `poseidon2Permutation`
- `aesEncryptBufferCbc`
- `aesDecryptBufferCbc`
- `eccGrumpkinBatchMul`
- `acirVkAsFieldsMegaHonk` **NEW!**

Pattern:

```objc
uint8_t* out_ptr = nullptr;
size_t out_len = 0;
bool success = bb_method_name(..., &out_ptr, &out_len);

if (success) {
    std::vector<uint8_t> resultCopy(out_ptr, out_ptr + out_len);
    bb_free_buffer(out_ptr, out_len); // Free immediately
    // ... return resultCopy
}
```

### Methods with Boolean Return

These methods return `bool` directly:

- `ecdsaVerifySignature`
- `schnorrVerifySignature`

Pattern:

```objc
bool result = bb_method_name(...);
// Return jsi::Value(result) instead of ArrayBuffer
```

### Methods with Multiple Inputs

Extract each ArrayBuffer separately:

```objc
auto input1AB = args[0].asObject(rt).getArrayBuffer(rt);
auto input2AB = args[1].asObject(rt).getArrayBuffer(rt);
uint8_t v = (uint8_t)args[2].asNumber(); // For ECDSA v byte
```

## Final Registration

After all methods are created, register them:

```objc
// Install on globalThis.__bbnative
jsi::Object bbnative(runtime);
bbnative.setProperty(runtime, "acirProveAztecClient", std::move(acirProve));
bbnative.setProperty(runtime, "srsInitSrs", std::move(srsInitSrs));
bbnative.setProperty(runtime, "srsInitGrumpkinSrs", std::move(srsInitGrumpkinSrs));
bbnative.setProperty(runtime, "acirGatesAztecClient", std::move(acirGatesAztecClient));

// Pedersen
bbnative.setProperty(runtime, "pedersenCommit", std::move(pedersenCommit));
bbnative.setProperty(runtime, "pedersenHash", std::move(pedersenHash));
bbnative.setProperty(runtime, "pedersenHashes", std::move(pedersenHashes));
bbnative.setProperty(runtime, "pedersenHashBuffer", std::move(pedersenHashBuffer));

// Poseidon2
bbnative.setProperty(runtime, "poseidon2Hash", std::move(poseidon2Hash));
bbnative.setProperty(runtime, "poseidon2Hashes", std::move(poseidon2Hashes));
bbnative.setProperty(runtime, "poseidon2Permutation", std::move(poseidon2Permutation));

// Blake2s
bbnative.setProperty(runtime, "blake2s", std::move(blake2s));
bbnative.setProperty(runtime, "blake2sToField", std::move(blake2sToField));

// AES
bbnative.setProperty(runtime, "aesEncryptBufferCbc", std::move(aesEncryptBufferCbc));
bbnative.setProperty(runtime, "aesDecryptBufferCbc", std::move(aesDecryptBufferCbc));

// BN254
bbnative.setProperty(runtime, "bn254FrSqrt", std::move(bn254FrSqrt));

// Grumpkin ECC
bbnative.setProperty(runtime, "eccGrumpkinMul", std::move(eccGrumpkinMul));
bbnative.setProperty(runtime, "eccGrumpkinAdd", std::move(eccGrumpkinAdd));
bbnative.setProperty(runtime, "eccGrumpkinBatchMul", std::move(eccGrumpkinBatchMul));
bbnative.setProperty(runtime, "eccGrumpkinGetRandomScalarModCircuitModulus", std::move(eccGrumpkinGetRandomScalarModCircuitModulus));
bbnative.setProperty(runtime, "eccGrumpkinReduce512BufferModCircuitModulus", std::move(eccGrumpkinReduce512BufferModCircuitModulus));

// ECDSA
bbnative.setProperty(runtime, "ecdsaComputePublicKey", std::move(ecdsaComputePublicKey));
bbnative.setProperty(runtime, "ecdsaConstructSignature", std::move(ecdsaConstructSignature));
bbnative.setProperty(runtime, "ecdsaRecoverPublicKeyFromSignature", std::move(ecdsaRecoverPublicKeyFromSignature));
bbnative.setProperty(runtime, "ecdsaVerifySignature", std::move(ecdsaVerifySignature));

// Schnorr
bbnative.setProperty(runtime, "schnorrComputePublicKey", std::move(schnorrComputePublicKey));
bbnative.setProperty(runtime, "schnorrConstructSignature", std::move(schnorrConstructSignature));
bbnative.setProperty(runtime, "schnorrVerifySignature", std::move(schnorrVerifySignature));

// Secp256k1 ECC
bbnative.setProperty(runtime, "eccSecp256k1Mul", std::move(eccSecp256k1Mul));
bbnative.setProperty(runtime, "eccSecp256k1GetRandomScalarModCircuitModulus", std::move(eccSecp256k1GetRandomScalarModCircuitModulus));
bbnative.setProperty(runtime, "eccSecp256k1Reduce512BufferModCircuitModulus", std::move(eccSecp256k1Reduce512BufferModCircuitModulus));

runtime.global().setProperty(runtime, "__bbnative", std::move(bbnative));

NSLog(@"[BBNativeJSI] ✅ JSI bindings installed on globalThis.__bbnative");
NSLog(@"[BBNativeJSI] ✅ Installed 32 methods (4 proving + 28 crypto)");
```

## Estimated Implementation Time

- **Per method**: ~5-10 minutes
- **28 methods**: ~2-3 hours
- **Testing**: ~1 hour
- **Total**: ~3-4 hours

## Next Steps

1. Implement all 28 methods following the pattern above
2. Test each method individually
3. Benchmark performance improvements
4. Update documentation

---

**Note**: Due to the large size of the code (~2000 lines), it's recommended to implement this
incrementally:

1. Start with Pedersen (4 methods)
2. Then Poseidon2 (3 methods)
3. Then the rest in groups

This allows for testing and validation at each stage.
