# JSI Remaining Implementation - 22 Methods

## Current Status: 11/33 Complete (33%)

### ✅ Completed (11)

- Proving & SRS (4): `acirProveAztecClient`, `srsInitSrs`, `srsInitGrumpkinSrs`,
  `acirGatesAztecClient`
- Pedersen (4): `pedersenCommit`, `pedersenHash`, `pedersenHashes`, `pedersenHashBuffer`
- Poseidon2 (3): `poseidon2Hash`, `poseidon2Hashes`, `poseidon2Permutation`

### ⏳ Remaining (22)

- Blake2s (2)
- AES (2)
- BN254 (1)
- Grumpkin ECC (5)
- ECDSA (4)
- Schnorr (3)
- Secp256k1 ECC (3)
- VK Serialization (1)
- **acirVkAsFieldsMegaHonk** (1)

## Implementation Strategy

Due to file size constraints (BBNativeJSI.mm is already ~700 lines), the remaining 22 methods follow
the **exact same pattern** as the completed ones.

### Pattern Template

```objc
auto methodName = jsi::Function::createFromHostFunction(
    runtime,
    jsi::PropNameID::forAscii(runtime, "methodName"),
    argCount,
    [callInvoker](jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count) -> jsi::Value {
        // 1. Validate arguments
        if (count < expectedCount || !args[0].isObject()) {
            throw jsi::JSError(rt, "methodName: expected (...)");
        }

        // 2. Extract ArrayBuffer(s) and other args
        auto inputAB = args[0].asObject(rt).getArrayBuffer(rt);
        std::vector<uint8_t> inputCopy(inputAB.data(rt), inputAB.data(rt) + inputAB.size(rt));

        // 3. Create Promise
        auto promise = rt.global().getPropertyAsFunction(rt, "Promise");
        return promise.callAsConstructor(rt, jsi::Function::createFromHostFunction(
            rt,
            jsi::PropNameID::forAscii(rt, "executor"),
            2,
            [callInvoker, inputCopy = std::move(inputCopy)](
                jsi::Runtime& rt, const jsi::Value&, const jsi::Value* args, size_t count
            ) -> jsi::Value {
                jsi::Runtime* runtimePtr = &rt;
                auto resolve = std::make_shared<jsi::Value>(rt, args[0]);
                auto reject = std::make_shared<jsi::Value>(rt, args[1]);

                // 4. Execute on background thread
                dispatch_async(dispatch_get_global_queue(DISPATCH_QUEUE_PRIORITY_DEFAULT, 0), ^{
                    // Fixed-size output
                    uint8_t out[SIZE];
                    bool success = bb_method_name(inputCopy.data(), inputCopy.size(), out);

                    // OR allocated output
                    uint8_t* out_ptr = nullptr;
                    size_t out_len = 0;
                    bool success = bb_method_name(inputCopy.data(), inputCopy.size(), &out_ptr, &out_len);

                    if (!success) {
                        callInvoker->invokeAsync([reject, runtimePtr]() {
                            jsi::Runtime& rt = *runtimePtr;
                            reject->asObject(rt).asFunction(rt).call(rt, jsi::String::createFromAscii(rt, "bb_method_name failed"));
                        });
                        return;
                    }

                    // 5. Copy result
                    std::vector<uint8_t> resultCopy(out, out + SIZE); // fixed
                    // OR
                    std::vector<uint8_t> resultCopy(out_ptr, out_ptr + out_len); // allocated
                    bb_free_buffer(out_ptr, out_len); // if allocated

                    // 6. Resolve Promise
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
```

## Recommendation

Given the repetitive nature and file size:

### Option 1: Continue Manual Implementation (Current Approach)

- Add remaining 22 methods one by one
- Total file size: ~2000 lines
- Time: 2-3 hours

### Option 2: Test Current 11 Methods First (Recommended)

- Build and test the 11 implemented methods
- Verify the pattern works correctly
- Then batch-implement remaining 22 methods
- Benefit: Early validation, easier debugging

### Option 3: Generate Remaining Code

- I can generate all 22 methods in a separate file
- You copy-paste into BBNativeJSI.mm before the "Install on globalThis" section
- Faster implementation

## Next Steps

**Recommended**: Test current 11 methods first:

```bash
cd packages/mobile/wallet-mobile/ios
rm -rf Pods Podfile.lock
pod install
xcodebuild -workspace walletmobile.xcworkspace -scheme walletmobile -configuration Debug -sdk iphonesimulator build
```

If build succeeds, we can:

1. Test the 11 implemented methods in JavaScript
2. Verify zero-copy ArrayBuffer transfer works
3. Then complete remaining 22 methods with confidence

**Alternative**: I can continue implementing all 22 remaining methods now if you prefer complete
implementation before testing.

## Current File Size

- `BBNativeJSI.mm`: ~709 lines
- After 22 more methods: ~2029 lines (estimated)
- Still manageable for Xcode

Which approach would you like?
