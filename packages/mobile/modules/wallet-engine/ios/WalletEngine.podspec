Pod::Spec.new do |s|
  s.name           = 'WalletEngine'
  s.version        = '0.0.1'
  s.summary        = 'Hosts the wallet page in a web view that never shows'
  s.description    = 'Serves the bundled wallet page to a hidden web view and relays its state and requests'
  s.author         = 'zk.money'
  s.homepage       = 'https://zk.money'
  s.platforms      = { :ios => '18.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  s.source_files = '*.swift'
  s.resource_bundles = { 'WalletEngine_privacy' => ['PrivacyInfo.xcprivacy'] }
  # The built page, copied here by `pnpm engine:sync`. A folder, so its paths survive in the app.
  # Then the native prover's CRS, copied here by `pnpm prover:sync`. Without it the first proof
  # downloads the CRS.
  crs = 'zkm-prover-v6-crs'
  s.resources = ['engine-page'] + (File.exist?(File.join(__dir__, crs)) ? [crs] : [])
  # The native prover, copied here by `pnpm prover:sync`. Without it the page proves with bb.js.
  prover = 'ZkmProverV6.xcframework'
  s.vendored_frameworks = prover if File.exist?(File.join(__dir__, prover))
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }
end
