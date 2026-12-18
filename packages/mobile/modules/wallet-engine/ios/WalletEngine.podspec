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
  # The app's aztec-rs PXE and its artifacts, copied here by native-pxe/build-ios.sh
  # (internal-docs/mobile/native-pxe.md). With it the page runs no PXE of its own and the PXE proves,
  # so the native prover is left out: both link barretenberg.
  pxe = 'NativePxeCore.xcframework'
  pxe_artifacts = 'native-pxe-artifacts'
  native_pxe = File.exist?(File.join(__dir__, pxe)) && File.exist?(File.join(__dir__, pxe_artifacts))
  s.resources += [pxe_artifacts] if native_pxe
  # The native prover, copied here by `pnpm prover:sync`. Without it the page proves with bb.js.
  prover = 'ZkmProverV6.xcframework'
  if native_pxe
    s.vendored_frameworks = pxe
    s.libraries = ['c++', 'iconv']
    s.frameworks = ['CoreFoundation', 'Security']
  elsif File.exist?(File.join(__dir__, prover))
    s.vendored_frameworks = prover
  end
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }
end
