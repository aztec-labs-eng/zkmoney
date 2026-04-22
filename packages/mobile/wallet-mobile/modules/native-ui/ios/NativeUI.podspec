Pod::Spec.new do |s|
  s.name           = 'NativeUI'
  s.version        = '1.0.0'
  s.summary        = 'Native SwiftUI home screen, tab bar, and search overlay'
  s.description    = 'Expo module providing native SwiftUI views for home screen, tab bar, and search'
  s.license        = 'MIT'
  s.author         = 'Obsidion'
  s.homepage       = 'https://obsidion.xyz'
  s.platforms      = { :ios => '15.0' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.resource_bundles = {
    'NativeUI' => ['Assets.xcassets', 'Fonts/*.ttf']
  }

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_COMPILATION_MODE' => 'wholemodule'
  }

  s.source_files = "**/*.{h,m,swift}"
end
