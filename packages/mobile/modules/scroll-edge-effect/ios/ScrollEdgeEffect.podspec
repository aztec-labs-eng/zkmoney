Pod::Spec.new do |s|
  s.name           = 'ScrollEdgeEffect'
  s.version        = '0.0.1'
  s.summary        = "UIKit's scroll edge effect under a band over a scroll view's top edge"
  s.description    = 'Wraps UIScrollEdgeElementContainerInteraction (iOS 26) in a view the app places over a scroll view'
  s.author         = 'zk.money'
  s.homepage       = 'https://zk.money'
  s.platforms      = { :ios => '18.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '*.swift'
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }
end
