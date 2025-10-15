Pod::Spec.new do |s|
  s.name         = 'ACVMRN'
  s.version      = '0.1.0'
  s.summary      = 'ACVM for React Native (iOS)'
  s.description  = 'iOS bridge exposing Noir ACVM via C ABI and Swift.'
  s.homepage     = 'https://example.com'
  s.license      = { :type => 'MIT' }
  s.author       = { 'ACVMRN' => 'dev@example.com' }
  s.platform     = :ios, '15.1'
  s.source       = { :git => 'https://example.com/acvmrn.git', :tag => s.version.to_s }

  s.source_files = 'ACVMNative.{m,swift}'
  s.requires_arc = true

  s.vendored_frameworks = '../XCFrameworks/ACVMRN.xcframework'

  s.dependency 'React-Core'
end


