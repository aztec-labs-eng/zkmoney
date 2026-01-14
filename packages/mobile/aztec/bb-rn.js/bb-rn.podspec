require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

# Load Nitro autolinking helper
nitro_autolinking_script = File.join(__dir__, "nitrogen", "generated", "ios", "BBRN+autolinking.rb")
if File.exist?(nitro_autolinking_script)
  load nitro_autolinking_script
end

Pod::Spec.new do |s|
  s.name         = "bb-rn"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = "https://github.com/obsidionlabs/obsidion-wallet"
  s.license      = package["license"]
  s.authors      = { "Obsidion" => "dev@obsidion.xyz" }
  s.platforms    = { :ios => "15.1" }
  s.source       = { :git => "https://github.com/obsidionlabs/obsidion-wallet.git", :tag => "#{s.version}" }

  s.source_files = [
    # Legacy (keep for now, can remove after Nitro is stable)
    "ios/BBRN.h",
    "ios/BBRN.mm",
    # Nitro HybridObject implementation
    "ios/HybridBBRN.hpp",
    "ios/HybridBBRN.mm",
    # Nitrogen generated specs
    "nitrogen/generated/shared/c++/*.hpp",
    "nitrogen/generated/shared/c++/*.cpp",
    "nitrogen/generated/ios/*.hpp",
    "nitrogen/generated/ios/*.cpp",
    "nitrogen/generated/ios/*.mm"
  ]
  
  s.requires_arc = true
  
  # Preserve native build artifacts and scripts
  s.preserve_paths = [
    "native/Frameworks/BBRN.xcframework",
    "native/Rust/**/*",
    "native/Scripts/**/*"
  ]

  s.vendored_frameworks = 'native/Frameworks/BBRN.xcframework'
  
  # Dependencies
  s.dependency "React"
  s.dependency "react-native-nitro-modules"
  
  # Use install_modules_dependencies helper (React Native 0.71+)
  if defined?(install_modules_dependencies()) != nil
    install_modules_dependencies(s)
  else
    # Old React Native versions
    s.dependency "React-Core"
    s.dependency "React-callinvoker"
    s.dependency "ReactCommon/turbomodule/core"
  end
  
  # C++20 for JSI and Nitro
  s.pod_target_xcconfig = {
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++20',
    'CLANG_CXX_LIBRARY' => 'libc++',
    'HEADER_SEARCH_PATHS' => [
      '"$(PODS_TARGET_SRCROOT)/native/Frameworks/BBRN.xcframework/ios-arm64/Headers"',
      '"$(PODS_TARGET_SRCROOT)/native/Frameworks/BBRN.xcframework/ios-simulator-arm64/Headers"',
      '"$(PODS_TARGET_SRCROOT)/nitrogen/generated/shared/c++"',
      '"$(PODS_TARGET_SRCROOT)/nitrogen/generated/ios"'
    ].join(' ')
  }
  
  # Add Nitro autolinking if available
  if defined?(add_bbrn_nitro_autolinking)
    add_bbrn_nitro_autolinking(s)
  end
end