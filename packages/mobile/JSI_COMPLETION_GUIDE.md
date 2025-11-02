# JSI Implementation Completion Guide

## Current Status: 16/33 methods implemented (48%)

### ✅ Implemented in BBNativeJSI.mm (16 methods)

- Proving & SRS (4): `acirProveAztecClient`, `srsInitSrs`, `srsInitGrumpkinSrs`,
  `acirGatesAztecClient`
- Pedersen (4): `pedersenCommit`, `pedersenHash`, `pedersenHashes`, `pedersenHashBuffer`
- Poseidon2 (3): `poseidon2Hash`, `poseidon2Hashes`, `poseidon2Permutation`
- Blake2s (2): `blake2s`, `blake2sToField`
- AES (2): `aesEncryptBufferCbc`, `aesDecryptBufferCbc`
- BN254 (1): `bn254FrSqrt`

### ⏳ Remaining (17 methods)

- **Grumpkin ECC (5)**: Implementation code in `JSI_FINAL_17_METHODS.txt` (lines 1-263)
- **ECDSA (4)**: Implementation code in `JSI_FINAL_17_METHODS.txt` (lines 265-468)
- **Schnorr (3)**: Implementation code in `JSI_FINAL_7_METHODS.txt` (lines 1-145)
- **Secp256k1 ECC (3)**: Implementation code in `JSI_FINAL_7_METHODS.txt` (lines 147-277)
- **VK Serialization (1)**: Implementation code in `JSI_FINAL_7_METHODS.txt` (lines 279-331)
- **acirVkAsFieldsMegaHonk (1)**: Implementation code in `JSI_FINAL_7_METHODS.txt` (lines 333-370)

## How to Complete

### Step 1: Insert Remaining Methods

Open `BBNativeJSI.mm` and find line ~977:

```objc
// ========== Remaining ECC, ECDSA, Schnorr, VK methods ==========
// (Continuing with remaining 17 methods)
```

Replace this comment block with the contents of:

1. `JSI_FINAL_17_METHODS.txt` (Grumpkin ECC + ECDSA methods)
2. `JSI_FINAL_7_METHODS.txt` (Schnorr + Secp256k1 + VK methods)

### Step 2: Register All Methods

Find the "Install on globalThis.\_\_bbnative" section and update it to register all 33 methods:

```objc
// Install on globalThis.__bbnative
jsi::Object bbnative(runtime);

// Proving & SRS (4)
bbnative.setProperty(runtime, "acirProveAztecClient", std::move(acirProve));
bbnative.setProperty(runtime, "srsInitSrs", std::move(srsInitSrs));
bbnative.setProperty(runtime, "srsInitGrumpkinSrs", std::move(srsInitGrumpkinSrs));
bbnative.setProperty(runtime, "acirGatesAztecClient", std::move(acirGatesAztecClient));

// Pedersen (4)
bbnative.setProperty(runtime, "pedersenCommit", std::move(pedersenCommit));
bbnative.setProperty(runtime, "pedersenHash", std::move(pedersenHash));
bbnative.setProperty(runtime, "pedersenHashes", std::move(pedersenHashes));
bbnative.setProperty(runtime, "pedersenHashBuffer", std::move(pedersenHashBuffer));

// Poseidon2 (3)
bbnative.setProperty(runtime, "poseidon2Hash", std::move(poseidon2Hash));
bbnative.setProperty(runtime, "poseidon2Hashes", std::move(poseidon2Hashes));
bbnative.setProperty(runtime, "poseidon2Permutation", std::move(poseidon2Permutation));

// Blake2s (2)
bbnative.setProperty(runtime, "blake2s", std::move(blake2s));
bbnative.setProperty(runtime, "blake2sToField", std::move(blake2sToField));

// AES (2)
bbnative.setProperty(runtime, "aesEncryptBufferCbc", std::move(aesEncryptBufferCbc));
bbnative.setProperty(runtime, "aesDecryptBufferCbc", std::move(aesDecryptBufferCbc));

// BN254 (1)
bbnative.setProperty(runtime, "bn254FrSqrt", std::move(bn254FrSqrt));

// Grumpkin ECC (5)
bbnative.setProperty(runtime, "eccGrumpkinMul", std::move(eccGrumpkinMul));
bbnative.setProperty(runtime, "eccGrumpkinAdd", std::move(eccGrumpkinAdd));
bbnative.setProperty(runtime, "eccGrumpkinBatchMul", std::move(eccGrumpkinBatchMul));
bbnative.setProperty(runtime, "eccGrumpkinGetRandomScalarModCircuitModulus", std::move(eccGrumpkinGetRandomScalarModCircuitModulus));
bbnative.setProperty(runtime, "eccGrumpkinReduce512BufferModCircuitModulus", std::move(eccGrumpkinReduce512BufferModCircuitModulus));

// ECDSA (4)
bbnative.setProperty(runtime, "ecdsaComputePublicKey", std::move(ecdsaComputePublicKey));
bbnative.setProperty(runtime, "ecdsaConstructSignature", std::move(ecdsaConstructSignature));
bbnative.setProperty(runtime, "ecdsaRecoverPublicKeyFromSignature", std::move(ecdsaRecoverPublicKeyFromSignature));
bbnative.setProperty(runtime, "ecdsaVerifySignature", std::move(ecdsaVerifySignature));

// Schnorr (3)
bbnative.setProperty(runtime, "schnorrComputePublicKey", std::move(schnorrComputePublicKey));
bbnative.setProperty(runtime, "schnorrConstructSignature", std::move(schnorrConstructSignature));
bbnative.setProperty(runtime, "schnorrVerifySignature", std::move(schnorrVerifySignature));

// Secp256k1 ECC (3)
bbnative.setProperty(runtime, "eccSecp256k1Mul", std::move(eccSecp256k1Mul));
bbnative.setProperty(runtime, "eccSecp256k1GetRandomScalarModCircuitModulus", std::move(eccSecp256k1GetRandomScalarModCircuitModulus));
bbnative.setProperty(runtime, "eccSecp256k1Reduce512BufferModCircuitModulus", std::move(eccSecp256k1Reduce512BufferModCircuitModulus));

// VK Serialization (1)
bbnative.setProperty(runtime, "acirVkAsFieldsMegaHonk", std::move(acirVkAsFieldsMegaHonk));

runtime.global().setProperty(runtime, "__bbnative", std::move(bbnative));

NSLog(@"[BBNativeJSI] ✅ JSI bindings installed on globalThis.__bbnative (async with Promise)");
NSLog(@"[BBNativeJSI] ✅ Installed 33 methods: proving(2), srs(2), pedersen(4), poseidon2(3), blake2s(2), aes(2), bn254(1), grumpkin(5), ecdsa(4), schnorr(3), secp256k1(3), vk(1)");
```

### Step 3: Build & Test

```bash
cd packages/mobile/wallet-mobile/ios
rm -rf Pods Podfile.lock
pod install
xcodebuild -workspace walletmobile.xcworkspace -scheme walletmobile -configuration Debug -sdk iphonesimulator build
```

## Expected File Size

- Current `BBNativeJSI.mm`: ~1000 lines
- After completion: ~2100 lines
- All 33 JSI methods fully implemented with async Promise pattern

## Verification Checklist

- [ ] All 33 methods declared as `auto methodName = jsi::Function::createFromHostFunction`
- [ ] All methods use `dispatch_async` for background execution
- [ ] All methods return JavaScript `Promise`
- [ ] All methods use `CallInvoker->invokeAsync` for Promise resolution
- [ ] All allocated buffers freed with `bb_free_buffer`
- [ ] All 33 methods registered on `__bbnative` object
- [ ] Build succeeds without errors
- [ ] NSLog shows "Installed 33 methods"

## Performance Benefits

- **Zero-copy**: `ArrayBuffer` directly passed to C ABI (no `Uint8Array` → `number[]` conversion)
- **Async**: All crypto operations run on background threads (no UI freezes)
- **Fast**: Direct C ABI calls (no Swift bridge overhead)

## Next Steps After Completion

1. Test in JavaScript: `const jsi = (globalThis as any).__bbnative;`
2. Verify all 33 methods are accessible
3. Test with actual proof generation
4. Measure performance improvements

---

**Note**: The implementation files (`JSI_FINAL_17_METHODS.txt` and `JSI_FINAL_7_METHODS.txt`)
contain the complete, ready-to-use code for all remaining 17 methods. Simply copy-paste them into
`BBNativeJSI.mm` at the marked location.
