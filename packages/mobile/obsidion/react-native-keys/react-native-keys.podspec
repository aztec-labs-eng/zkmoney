require 'json'

package = JSON.parse(File.read(File.join(__dir__, 'package.json')))

Pod::Spec.new do |s|
  s.name           = 'react-native-keys'
  s.version        = package['version']
  s.summary        = 'Secure Keys for React Native - P256 signing and master secret storage'
  s.description    = 'iOS Secure Enclave P256 key management, signing, and master secret storage using CryptoKit'
  s.license        = package['license']
  s.author         = 'Obsidion Labs'
  s.homepage       = 'https://github.com/AztecProtocol/aztec-wallet'
  s.platforms      = { :ios => '13.4' }
  s.swift_version  = '5.4'
  s.source         = { :git => 'https://github.com/AztecProtocol/aztec-wallet.git', :tag => "v#{s.version}" }
  s.static_framework = true
  s.requires_arc   = true

  s.source_files   = [
    'ios/SecureKeys.h',
    'ios/SecureKeys.mm',
    'ios/**/*.swift'
  ]

  # React Native dependencies (like bb-rn)
  if defined?(install_modules_dependencies()) != nil
    install_modules_dependencies(s)
    s.dependency 'React'
  else
    s.dependency 'React'
    s.dependency 'React-Core'
    s.dependency 'React-callinvoker'
    s.dependency 'ReactCommon/turbomodule/core'
  end

  # C++20 for JSI, Swift/Objective-C++ compatibility
  s.pod_target_xcconfig = {
    'CLANG_CXX_LANGUAGE_STANDARD' => 'c++20',
    'CLANG_CXX_LIBRARY' => 'libc++',
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule',
    'SWIFT_OBJC_INTERFACE_HEADER_NAME' => 'react_native_keys-Swift.h'
  }

  # Ensure user projects can find the Swift-generated header
  s.user_target_xcconfig = {
    'SWIFT_INCLUDE_PATHS' => '$(PODS_TARGET_SRCROOT)/ios'
  }
end

