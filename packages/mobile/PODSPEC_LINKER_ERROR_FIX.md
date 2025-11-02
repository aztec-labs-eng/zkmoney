# Podspec Linker Error Fix

## Problem

The linker is failing with:

```
ld: library 'BBSwiftLib' not found
```

The linker command shows both:

```
-lBBSwift -lBBSwiftLib
```

## Root Cause

When using `s.vendored_frameworks` with an XCFramework containing a static library, CocoaPods:

1. Creates a Swift module (`BBSwift`) from `s.source_files`
2. Tries to link the static library from the XCFramework (`libBBSwiftLib.a`)
3. But the XCFramework extraction to `XCFrameworkIntermediates/BBSwift/` is empty!

The issue is that CocoaPods doesn't correctly extract static libraries from XCFrameworks in all
cases.

## Solution: Use Direct Library Linking

Instead of relying on CocoaPods to extract the XCFramework, we should:

1. Keep the minimal Swift module for `BBSwift`
2. Directly link the static library using `s.libraries` or `s.xcconfig`

### Option 1: Use `s.libraries` with correct path (RECOMMENDED)

Update `BBSwift.podspec`:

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

  # Minimal Swift file to create the module
  s.source_files = "Swift/Sources/BBSwift/BBSwiftModule.swift"
  s.requires_arc = true

  # Preserve the XCFramework
  s.preserve_paths = "Frameworks/BBSwift.xcframework"

  # Swift version
  s.swift_version = "6.0"

  # iOS deployment target
  s.ios.deployment_target = "15.1"

  # Link the static library directly
  s.xcconfig = {
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++17',
    'CLANG_CXX_LIBRARY' => 'libc++',
    'OTHER_LDFLAGS' => '$(inherited) -force_load "$(PODS_ROOT)/../../../bb-swift/Frameworks/BBSwift.xcframework/ios-simulator-arm64/libBBSwiftLib.a"',
    'HEADER_SEARCH_PATHS' => '$(inherited) "$(PODS_ROOT)/../../../bb-swift/Frameworks/BBSwift.xcframework/ios-simulator-arm64/Headers"'
  }
end
```

### Option 2: Use post_install hook in Podfile

Keep `BBSwift.podspec` simple and add linking in `Podfile`:

```ruby
post_install do |installer|
  # ... existing post_install code ...

  # Link BBSwift static library
  installer.pods_project.targets.each do |target|
    if target.name == 'BBSwift'
      target.build_configurations.each do |config|
        xcframework_path = File.join(__dir__, '..', '..', 'bb-swift', 'Frameworks', 'BBSwift.xcframework')

        # Determine which slice to use based on SDK
        if config.build_settings['SDKROOT'] =~ /simulator/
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
  end
end
```

## Recommended Approach

Use **Option 1** (xcconfig in podspec) because:

- ✅ Self-contained in the podspec
- ✅ No Podfile modifications needed
- ✅ Cleaner separation of concerns

However, it has a limitation: the path is hardcoded for simulator. For a production build, you'd
need to handle both device and simulator.

For a more robust solution, use **Option 2** (Podfile post_install) which can dynamically select the
correct slice based on the SDK.

## Testing

After applying the fix:

```bash
cd packages/mobile/wallet-mobile/ios
rm -rf Pods Podfile.lock
pod install
xcodebuild -workspace walletmobile.xcworkspace -scheme walletmobile -configuration Debug -sdk iphonesimulator build
```

The build should succeed without the `ld: library 'BBSwiftLib' not found` error.
