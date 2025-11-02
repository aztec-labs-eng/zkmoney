# Podspec Verification for Full JSI Migration

## ✅ Current Status Analysis

### bb-rn.podspec - **CORRECT** ✅

The `bb-rn.podspec` is properly configured for full JSI migration:

```ruby
# ✅ CORRECT: Only JSI files, no old Promise bridge
s.source_files = [
  "ios/BBNativeJSI.h",
  "ios/BBNativeJSI.mm"
]

# ✅ CORRECT: Only JSI header exposed
s.public_header_files = "ios/BBNativeJSI.h"

# ✅ CORRECT: React-callinvoker for async JSI
s.dependency "React-callinvoker"

# ✅ CORRECT: BBSwift XCFramework dependency
s.dependency "BBSwift"

# ✅ CORRECT: C++17 and header paths for bbswift.h
s.pod_target_xcconfig = {
  'CLANG_CXX_LANGUAGE_STANDARD' => 'c++17',
  'CLANG_CXX_LIBRARY' => 'libc++',
  'HEADER_SEARCH_PATHS' => [
    '"$(PODS_TARGET_SRCROOT)/../bb-swift/Frameworks/BBSwift.xcframework/ios-arm64/Headers"',
    '"$(PODS_TARGET_SRCROOT)/../bb-swift/Frameworks/BBSwift.xcframework/ios-simulator-arm64/Headers"'
  ].join(' ')
}
```

**Status**: ✅ No changes needed

---

### BBSwift.podspec - **NEEDS UPDATE** ⚠️

The `BBSwift.podspec` still includes Swift bridge files that are **no longer needed** for JSI:

```ruby
# ⚠️ ISSUE: Swift bridge files are included but not used by JSI
s.source_files = "Swift/Sources/BBSwift/**/*.{swift,h,m}"
```

**Why this is an issue:**

1. The Swift bridge (`GeneratedBridge.swift`, `BBSwift.swift`) was used by the old Promise bridge
2. JSI calls the C ABI directly from Objective-C++, bypassing Swift entirely
3. The Swift module is still being compiled but never used
4. This adds unnecessary build time and complexity

**What's actually needed:**

- ✅ XCFramework (contains Rust static library + C ABI headers) - **USED BY JSI**
- ❌ Swift bridge files - **NOT USED BY JSI**

---

## 🔧 Recommended Fix for BBSwift.podspec

Since we're going **full JSI** and the C ABI is directly accessible from Objective-C++, we should
simplify `BBSwift.podspec`:

### Option 1: Remove Swift Bridge Entirely (Recommended)

```ruby
Pod::Spec.new do |s|
  s.name         = "BBSwift"
  s.version      = "0.1.0"
  s.summary      = "Barretenberg cryptographic library (XCFramework for JSI)"
  s.homepage     = "https://github.com/zkpassport/aztec-packages"
  s.license      = { :type => "MIT" }
  s.authors      = { "Obsidion" => "dev@obsidion.xyz" }
  s.platforms    = { :ios => "15.1" }
  s.source       = { :path => "." }

  # XCFramework contains:
  # - Rust static library (libbbswift.a)
  # - C ABI headers (bbswift.h)
  s.vendored_frameworks = "Frameworks/BBSwift.xcframework"

  # iOS deployment target
  s.ios.deployment_target = "15.1"

  # No Swift files needed for JSI
  # JSI calls C ABI directly from Objective-C++
end
```

**Benefits:**

- ✅ Cleaner: No unused Swift bridge code
- ✅ Faster builds: No Swift compilation
- ✅ Simpler: Just the XCFramework
- ✅ Correct: Matches the JSI architecture

### Option 2: Keep Swift Bridge for Compatibility (If needed)

If you want to keep the Swift bridge for `acirVkAsFieldsMegaHonk` (which still uses the Promise
bridge):

```ruby
Pod::Spec.new do |s|
  s.name         = "BBSwift"
  s.version      = "0.1.0"
  s.summary      = "Barretenberg cryptographic library"
  s.homepage     = "https://github.com/zkpassport/aztec-packages"
  s.license      = { :type => "MIT" }
  s.authors      = { "Obsidion" => "dev@obsidion.xyz" }
  s.platforms    = { :ios => "15.1" }
  s.source       = { :path => "." }

  # Include Swift bridge files (for acirVkAsFieldsMegaHonk only)
  s.source_files = "Swift/Sources/BBSwift/**/*.{swift,h,m}"
  s.requires_arc = true

  # Use pre-built XCFramework for Rust static library
  s.vendored_frameworks = "Frameworks/BBSwift.xcframework"

  # Swift version
  s.swift_version = "6.0"

  # iOS deployment target
  s.ios.deployment_target = "15.1"

  # Compiler flags for C++
  s.pod_target_xcconfig = {
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++17',
    'CLANG_CXX_LIBRARY' => 'libc++'
  }
end
```

**Note**: This is the **current state** - keep it if `acirVkAsFieldsMegaHonk` needs the Swift
bridge.

---

## 📊 Architecture Comparison

### Before (Promise Bridge)

```
JavaScript (native.ts)
    ↓ [Promise bridge, number[] conversion]
Swift (BBNative.swift)
    ↓ [Swift bridge]
Rust (lib.rs - Swift bridge functions)
    ↓
C++ (bb_rs)
```

### After (Full JSI)

```
JavaScript (native.ts)
    ↓ [JSI, ArrayBuffer zero-copy]
Objective-C++ (BBNativeJSI.mm)
    ↓ [Direct C ABI call]
Rust (lib.rs - C ABI functions)
    ↓
C++ (bb_rs)
```

**Swift is completely bypassed in the JSI path!**

---

## 🔍 Files Analysis

### Files That Are Used (JSI Path)

- ✅ `bb-rn.js/ios/BBNativeJSI.h` - JSI module header
- ✅ `bb-rn.js/ios/BBNativeJSI.mm` - JSI implementation
- ✅ `bb-swift/Rust/src/lib.rs` - C ABI exports
- ✅ `bb-swift/Rust/include/bbswift.h` - C ABI header
- ✅ `bb-swift/Frameworks/BBSwift.xcframework` - Rust static library + headers

### Files That Are NOT Used (JSI Path)

- ❌ `bb-rn.js/ios/BBNative.swift` - **DELETED** (old Promise bridge)
- ❌ `bb-rn.js/ios/BBNative.m` - **DELETED** (old Promise bridge)
- ⚠️ `bb-swift/Swift/Sources/BBSwift/BBSwift.swift` - **NOT USED BY JSI** (only for
  `acirVkAsFieldsMegaHonk`)
- ⚠️ `bb-swift/Swift/Sources/BBSwift/GeneratedBridge.swift` - **NOT USED BY JSI**

---

## 🎯 Recommendation

### For Full JSI Migration (Recommended)

**Update `BBSwift.podspec` to Option 1** (remove Swift bridge):

```ruby
Pod::Spec.new do |s|
  s.name         = "BBSwift"
  s.version      = "0.1.0"
  s.summary      = "Barretenberg cryptographic library (XCFramework for JSI)"
  s.homepage     = "https://github.com/zkpassport/aztec-packages"
  s.license      = { :type => "MIT" }
  s.authors      = { "Obsidion" => "dev@obsidion.xyz" }
  s.platforms    = { :ios => "15.1" }
  s.source       = { :path => "." }

  s.vendored_frameworks = "Frameworks/BBSwift.xcframework"
  s.ios.deployment_target = "15.1"
end
```

**Then migrate `acirVkAsFieldsMegaHonk` to JSI** by:

1. Adding `bb_acir_vk_as_fields_mega_honk` C ABI export in `lib.rs`
2. Adding C header declaration in `bbswift.h`
3. Adding JSI binding in `BBNativeJSI.mm`
4. Updating `native.ts` to use JSI fast-path

### For Hybrid Approach (Keep Current)

**Keep `BBSwift.podspec` as-is** if you want to:

- Keep `acirVkAsFieldsMegaHonk` using the Swift bridge
- Maintain backward compatibility
- Migrate `acirVkAsFieldsMegaHonk` to JSI later

---

## ✅ Summary

### bb-rn.podspec

- ✅ **CORRECT** - Fully configured for JSI
- ✅ No changes needed
- ✅ Old Promise bridge files removed

### BBSwift.podspec

- ⚠️ **PARTIALLY CORRECT** - XCFramework is correct
- ⚠️ Swift bridge files are included but not used by JSI
- 🔧 **RECOMMENDATION**: Remove Swift bridge for full JSI migration
- 🔧 **ALTERNATIVE**: Keep as-is if `acirVkAsFieldsMegaHonk` needs it

### Next Steps

1. Decide: Full JSI (remove Swift bridge) or Hybrid (keep Swift bridge)?
2. If Full JSI: Update `BBSwift.podspec` to Option 1
3. If Hybrid: Keep current `BBSwift.podspec`
4. Implement remaining JSI bindings in `BBNativeJSI.mm`
5. Test all methods

---

**Current Architecture**: ✅ 31/32 methods use JSI, 1 method (`acirVkAsFieldsMegaHonk`) uses Swift
bridge  
**Recommended**: Migrate last method to JSI for 100% JSI coverage
