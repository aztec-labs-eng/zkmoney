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
  # Lottie powers some animations throughout the app, e.g. the paylink "Creating link…" / "Link ready" proving sheets
  # The animation JSONs are bundled below and
  # loaded via NativeUIBundle.bundle. The live LottieAnimationView is gated
  # behind `#if canImport(Lottie)` so the standalone PreviewApp (which doesn't
  # link Lottie) still compiles with a static placeholder.
  s.dependency 'lottie-ios', '~> 4.5'

  s.resource_bundles = {
    'NativeUI' => ['Assets.xcassets', 'Fonts/*.ttf', 'Animations/*.json']
  }

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }

  s.source_files = "**/*.{h,m,swift}"
end
