Pod::Spec.new do |s|
  s.name           = 'AppAttestModule'
  s.version        = '1.0.0'
  s.summary        = 'App Attest Module for Expo'
  s.description    = 'iOS App Attest (DCAppAttestService) native module for Expo'
  s.author         = 'Obsidion'
  s.homepage       = 'https://obsidion.xyz'
  s.platforms      = {
    :ios => '14.0',
  }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
