Pod::Spec.new do |s|
  s.name           = 'WalletEngine'
  s.version        = '0.0.1'
  s.summary        = 'Relays the app to the wallet engine in its JavaScript'
  s.description    = 'Relays the state and requests of the wallet engine, and signs and creates passkeys for it'
  s.author         = 'zk.money'
  s.homepage       = 'https://zk.money'
  s.platforms      = { :ios => '18.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '*.swift'
  s.resource_bundles = { 'WalletEngine_privacy' => ['PrivacyInfo.xcprivacy'] }
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }
end
