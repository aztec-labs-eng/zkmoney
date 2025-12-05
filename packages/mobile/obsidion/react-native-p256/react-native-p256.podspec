require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "react-native-p256"
  s.version      = package["version"]
  s.summary      = "Secure Enclave P256 signing for React Native"
  s.description  = "React Native native module for P256 (secp256r1) key management and signing using iOS Secure Enclave with CryptoKit"
  s.homepage     = "https://github.com/obsidionlabs/obsidion-wallet"
  s.license      = { :type => "MIT", :file => "LICENSE" }
  s.authors      = { "Obsidion" => "dev@obsidion.xyz" }
  s.platforms    = { :ios => "15.1" }
  s.source       = { :git => "https://github.com/obsidionlabs/obsidion-wallet.git", :tag => "#{s.version}" }

  s.source_files = "ios/**/*.{h,m,mm,swift}"
  s.requires_arc = true

  # Swift version
  s.swift_version = "5.0"

  # React Native dependencies
  s.dependency "React-Core"

  # iOS deployment target
  s.ios.deployment_target = "15.1"

  # System frameworks
  s.frameworks = "Foundation", "Security", "LocalAuthentication"
  s.weak_frameworks = "CryptoKit"
end

