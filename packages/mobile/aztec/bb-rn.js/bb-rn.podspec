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
    # Per-generation Nitro HybridObjects (generated from HybridBBRN.{hpp,mm} by
    # native/Scripts/gen-generation-hybrids.sh). HybridBBRN.{hpp,mm} is the
    # template, not compiled directly. HybridBBRNShared.inc is #included, not
    # a compiled unit — kept out of source_files, listed under preserve_paths.
    "ios/HybridBBRNV4.hpp",
    "ios/HybridBBRNV4.mm",
    "ios/HybridBBRNV5.hpp",
    "ios/HybridBBRNV5.mm",
    "ios/bbrn_alias_v4.h",
    "ios/bbrn_alias_v5.h",
    # Nitrogen generated specs
    "nitrogen/generated/shared/c++/*.hpp",
    "nitrogen/generated/shared/c++/*.cpp",
    "nitrogen/generated/ios/*.hpp",
    "nitrogen/generated/ios/*.cpp",
    "nitrogen/generated/ios/*.mm"
  ]

  s.requires_arc = true

  # Preserve native build artifacts, the shared impl include, the template, and scripts
  s.preserve_paths = [
    "native/Frameworks/BBRN_v4.xcframework",
    "native/Frameworks/BBRN_v5.xcframework",
    "native/Rust-v5/**/*",
    "native/Scripts/**/*",
    "ios/HybridBBRNShared.inc",
    "ios/HybridBBRN.hpp",
    "ios/HybridBBRN.mm"
  ]

  # Both generations' dynamic frameworks: distinct install names + v-suffixed
  # bb_* symbols (each variant TU's alias header binds to its own), so they link
  # side by side. Selected at runtime by Nitro box name (BBRNV4 | BBRNV5).
  s.vendored_frameworks = [
    'native/Frameworks/BBRN_v4.xcframework',
    'native/Frameworks/BBRN_v5.xcframework'
  ]

  # Dependencies (Nitro only - no TurboModule deps needed)
  s.dependency "React"
  s.dependency "NitroModules"

  # C++20 for JSI and Nitro
  s.pod_target_xcconfig = {
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++20',
    'CLANG_CXX_LIBRARY' => 'libc++',
    'HEADER_SEARCH_PATHS' => [
      # Dynamic frameworks carry no Headers/; the bb_* C ABI comes via each
      # variant hpp's relative include of the (shared-signature) crate header.
      '"$(PODS_TARGET_SRCROOT)/native/Rust-v5/include"',
      '"$(PODS_TARGET_SRCROOT)/nitrogen/generated/shared/c++"',
      '"$(PODS_TARGET_SRCROOT)/nitrogen/generated/ios"'
    ].join(' ')
  }
  
  # Add Nitro autolinking if available
  if defined?(add_bbrn_nitro_autolinking)
    add_bbrn_nitro_autolinking(s)
  end
end