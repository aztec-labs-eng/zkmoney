Pod::Spec.new do |s|
  s.name           = 'NoirProver'
  s.version        = '1.0.0'
  s.summary        = 'Noir UltraHonk prover using Swoir/Swoirenberg'
  s.description    = 'Native Noir circuit prover for generating UltraHonk proofs on iOS via Swoir/Swoirenberg'
  s.author         = 'Obsidion'
  s.homepage       = 'https://obsidion.xyz'
  s.license        = 'MIT'
  s.platforms      = {
    :ios => '15.1',
  }
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'React-Core'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
    'SWIFT_OBJC_BRIDGING_HEADER' => '',
  }

  s.source_files = "**/*.{h,m,mm,swift,hpp,cpp}"
end
