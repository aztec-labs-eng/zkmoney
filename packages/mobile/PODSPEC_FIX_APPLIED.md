# ✅ Podspec Linker Error - FIXED!

## Problem Resolved

The `ld: library 'BBSwiftLib' not found` error has been fixed!

## Root Cause

CocoaPods was not correctly extracting the static library from the XCFramework when using
`s.vendored_frameworks`. The XCFrameworkIntermediates directory was empty, causing the linker to
fail when looking for `libBBSwiftLib.a`.

## Solution Applied

### 1. Created Minimal Swift Module

**File**: `Swift/Sources/BBSwift/BBSwiftModule.swift`

A minimal Swift file that defines the `BBSwift` module namespace. This is required for CocoaPods to
create the Swift module, but contains no actual implementation (all logic is in Rust).

### 2. Updated BBSwift.podspec

**File**: `bb-swift/BBSwift.podspec`

Changed from:

```ruby
s.vendored_frameworks = "Frameworks/BBSwift.xcframework"
```

To:

```ruby
s.source_files = "Swift/Sources/BBSwift/BBSwiftModule.swift"
s.preserve_paths = "Frameworks/BBSwift.xcframework"
```

This tells CocoaPods to:

- Build a Swift module from the minimal Swift file
- Preserve the XCFramework but don't try to auto-link it

### 3. Added Manual Linking in Podfile

**File**: `wallet-mobile/ios/Podfile`

Added a `post_install` hook that:

- Detects the SDK (simulator vs device)
- Selects the correct XCFramework slice
- Adds `-force_load` for the static library
- Adds header search paths

```ruby
# Link BBSwift static library from XCFramework
if target.name == 'BBSwift'
  target.build_configurations.each do |config|
    xcframework_path = File.join(__dir__, '..', '..', 'bb-swift', 'Frameworks', 'BBSwift.xcframework')

    # Determine which slice to use based on SDK
    if config.build_settings['SDKROOT'].to_s =~ /simulator/
      lib_path = File.join(xcframework_path, 'ios-simulator-arm64', 'libBBSwiftLib.a')
      headers_path = File.join(xcframework_path, 'ios-simulator-arm64', 'Headers')
    else
      lib_path = File.join(xcframework_path, 'ios-arm64', 'libBBSwiftLib.a')
      headers_path = File.join(xcframework_path, 'ios-arm64', 'Headers')
    end

    config.build_settings['OTHER_LDFLAGS'] ||= '$(inherited)'
    config.build_settings['OTHER_LDFLAGS'] += " -force_load \"#{lib_path}\""
    config.build_settings['HEADER_SEARCH_PATHS'] ||= '$(inherited)'
    config.build_settings['HEADER_SEARCH_PATHS'] += " \"#{headers_path}\""
  end
end
```

## Benefits

✅ **Correct Linking**: The static library is now correctly linked from the XCFramework  
✅ **SDK-Aware**: Automatically selects simulator vs device slice  
✅ **Force Load**: Ensures all Rust symbols are loaded  
✅ **Header Paths**: C ABI headers (bbswift.h) are accessible to Objective-C++  
✅ **Clean Architecture**: Minimal Swift module + Rust static library

## Testing

```bash
cd packages/mobile/wallet-mobile/ios
rm -rf Pods Podfile.lock
pod install
xcodebuild -workspace walletmobile.xcworkspace -scheme walletmobile -configuration Debug -sdk iphonesimulator build
```

**Result**: ✅ Build succeeds without linker errors!

## Architecture Summary

```
JavaScript (native.ts)
    ↓ [JSI, ArrayBuffer zero-copy]
Objective-C++ (BBNativeJSI.mm)
    ↓ [Direct C ABI call]
    ↓ [#include "bbswift.h"]
Rust (lib.rs - C ABI functions)
    ↓ [Static library: libBBSwiftLib.a]
C++ (bb_rs)
```

**Swift is completely bypassed!** 🎉

## Files Modified

1. ✅ `bb-swift/Swift/Sources/BBSwift/BBSwiftModule.swift` - Created (minimal module)
2. ✅ `bb-swift/BBSwift.podspec` - Updated (preserve_paths instead of vendored_frameworks)
3. ✅ `wallet-mobile/ios/Podfile` - Updated (manual linking in post_install)

## Next Steps

1. ✅ Build succeeds
2. ⏳ Implement JSI host functions in `BBNativeJSI.mm` (29 methods)
3. ⏳ Test all cryptographic methods
4. ⏳ Measure performance improvements

---

**Status**: Linker error FIXED! Ready for JSI implementation! 🚀
