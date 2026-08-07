require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))
fabric_enabled = ENV['RCT_NEW_ARCH_ENABLED'] == '1'

Pod::Spec.new do |s|

  s.name         = 'noirc-abi-rn-v4'
  s.version      = '0.1.0'
  s.summary      = 'Noir ABI for React Native (iOS)'
  s.description  = 'React Native JSI bindings for Noir ABI functions (iOS only)'
  s.homepage     = "https://github.com/obsidionlabs/obsidion-wallet"
  s.license      = package["license"]
  s.authors      = { "Obsidion" => "dev@obsidion.xyz" }
  s.platforms    = { :ios => "15.1" }
  s.source       = { :git => "https://github.com/obsidionlabs/obsidion-wallet.git", :tag => "#{s.version}" }

  s.source_files = [
    'ios/NoircAbiRNV4.{h,mm}',
    'ios/noircabirn_alias_v4.h'
  ]
  s.requires_arc = true

  # React Native dependencies (New Architecture compatible)
  s.dependency "React"
  s.dependency "React-callinvoker"
  s.dependency "ReactCommon/turbomodule/core"  # JSI support
  
  if fabric_enabled
    install_modules_dependencies(s)
  else
    s.dependency "React-Core"
  end

  # iOS deployment target
  s.ios.deployment_target = "15.1"

  s.vendored_frameworks = 'XCFrameworks/NoircAbiRN_v4.xcframework'

  # Framework dependencies
  s.frameworks = "Foundation"

  # Preserve C symbols from XCFramework
  s.preserve_paths = 'XCFrameworks/NoircAbiRN_v4.xcframework/**/*'
  
  # Public header for umbrella import
  s.public_header_files = 'ios/NoircAbiRNV4.h'
  
  # Expose XCFramework headers via search paths
  s.xcconfig = {
    'HEADER_SEARCH_PATHS' => '"$(PODS_TARGET_SRCROOT)/XCFrameworks/NoircAbiRN_v4.xcframework/ios-arm64-simulator/Headers" "$(PODS_TARGET_SRCROOT)/XCFrameworks/NoircAbiRN_v4.xcframework/ios-arm64/Headers"',
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++20',
    'CLANG_CXX_LIBRARY' => 'libc++'
  }
  
  # C++ compile flags for JSI
  s.pod_target_xcconfig = {
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++20',
    'CLANG_CXX_LIBRARY' => 'libc++'
  }
end
