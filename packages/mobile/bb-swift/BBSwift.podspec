Pod::Spec.new do |s|
  s.name         = "BBSwift"
  s.version      = "0.1.0"
  s.summary      = "Barretenberg cryptographic library (XCFramework for JSI)"
  s.homepage     = "https://github.com/zkpassport/aztec-packages"
  s.license      = { :type => "MIT" }
  s.authors      = { "Obsidion" => "dev@obsidion.xyz" }
  s.platforms    = { :ios => "15.1" }
  s.source       = { :path => "." }

  # Check if new architecture is enabled
  fabric_enabled = ENV['RCT_NEW_ARCH_ENABLED'] == '1'

  # Minimal Swift file to create the module (required for CocoaPods)
  # The actual implementation is in the Rust static library
  s.source_files = "Swift/Sources/BBSwift/BBSwiftModule.swift"
  s.requires_arc = true

  # Preserve XCFramework (linked manually in Podfile post_install)
  # XCFramework contains:
  # - Rust static library (libBBSwiftLib.a)
  # - C ABI headers (bbswift.h)
  # JSI calls C ABI directly from Objective-C++
  s.preserve_paths = "Frameworks/BBSwift.xcframework"
  
  # Swift version
  s.swift_version = "6.0"
  
  # iOS deployment target
  s.ios.deployment_target = "15.1"
  
  # Compiler flags for C++ and new architecture
  compiler_flags = '-DFOLLY_NO_CONFIG -DFOLLY_MOBILE=1 -DFOLLY_USE_LIBCPP=1'
  if fabric_enabled
    compiler_flags += ' -DRCT_NEW_ARCH_ENABLED=1'
  end
  
  s.pod_target_xcconfig = {
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++17',
    'CLANG_CXX_LIBRARY' => 'libc++',
    'COMPILER_FLAGS' => compiler_flags,
    'HEADER_SEARCH_PATHS' =>
    '$(inherited) ' \
    '"$(PODS_ROOT)/BBSwift/Frameworks/BBSwift.xcframework/ios-arm64/Headers" ' \
    '"$(PODS_ROOT)/BBSwift/Frameworks/BBSwift.xcframework/ios-simulator-arm64/Headers"'
  }
  
  # Add React dependencies for new architecture
  if fabric_enabled
    s.dependency "React-Core"
    s.dependency "ReactCommon/turbomodule/core"
  end
end