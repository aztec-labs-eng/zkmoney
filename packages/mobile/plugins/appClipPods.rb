# The React Native App Clip's pods: the app's own, autolinked as the app's target links them, so
# the clip links WalletEngine with its bundled page and, when synced, the native prover.
# plugins/withAppClipPods.js wraps this in `target 'clip' do ... end` when CLIP=rn.
use_expo_modules!

config = use_native_modules!([
  'node',
  '--no-warnings',
  '--eval',
  'require(\'expo/bin/autolinking\')',
  'expo-modules-autolinking',
  'react-native-config',
  '--json',
  '--platform',
  'ios'
])

use_frameworks! :linkage => podfile_properties['ios.useFrameworks'].to_sym if podfile_properties['ios.useFrameworks']
use_frameworks! :linkage => ENV['USE_FRAMEWORKS'].to_sym if ENV['USE_FRAMEWORKS']

use_react_native!(
  :path => config[:reactNativePath],
  :hermes_enabled => podfile_properties['expo.jsEngine'] == nil || podfile_properties['expo.jsEngine'] == 'hermes',
  :app_path => "#{Pod::Config.instance.installation_root}/..",
  :privacy_file_aggregation_enabled => podfile_properties['apple.privacyManifestAggregationEnabled'] != 'false',
)
