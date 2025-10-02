Pod::Spec.new do |s|
  s.name         = "BBSwift"
  s.version      = "0.1.0"
  s.summary      = "Swift bindings for the Barretenberg cryptographic library"
  s.homepage     = "https://github.com/zkpassport/aztec-packages"
  s.license      = { :type => "MIT" }
  s.authors      = { "Obsidion" => "dev@obsidion.xyz" }
  s.platforms    = { :ios => "18.0" }
  s.source       = { :path => "." }

  # Include both BBSwift and BBSwiftLib
  s.source_files = [
    "Swift/Sources/BBSwift/**/*.{swift,h,m}",
    "Swift/Sources/BBSwiftLib/**/*.{c,h,m}"
  ]
  s.public_header_files = "Swift/Sources/BBSwiftLib/include/*.h"
  s.requires_arc = true

  # Swift version
  s.swift_version = "6.0"
  
  # iOS deployment target
  s.ios.deployment_target = "18.0"
  
  # Library search paths for the compiled Rust library
  # For development, use debug build for iOS simulator
  s.xcconfig = {
    'LIBRARY_SEARCH_PATHS' => '"$(PODS_ROOT)/../../../bb-swift/Rust/target/aarch64-apple-ios-sim/debug"',
    'OTHER_LDFLAGS' => '-lbbswift -lc++',
    'SWIFT_VERSION' => '6.0',
    'BBSWIFT_USE_LOCAL_BUILD' => '1'
  }
  
  # Library dependencies
  s.libraries = "c++"
end
