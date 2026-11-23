# zk.money mobile app

An Expo app for iOS and Android. It runs the web wallet's engine (`packages/mobile-engine`) in the app's Hermes, on Aztec's React Native stack, and draws its screens in React Native. [The mobile app](../../docs/mobile/README.md) explains the design.

This package is not a member of the monorepo's pnpm workspace. It has its own `pnpm-workspace.yaml` and lockfile, so run `pnpm` from this folder.

## Get Aztec's React Native stack

Metro takes the engine's Aztec packages from two checkouts beside this repository (`metro.config.js`):

- `aztec-packages-rn-parity`: Aztec's foundation, with `native-packages/react-native` and its `prebuilt/ios` and `prebuilt/android` native libraries (barretenberg and the ACVM). `AZTEC_FOUNDATION_DIR` names another folder.
- `aztec-node-test-rn-v6`: the `@aztec-labs/*` packages, built. `AZTEC_LABS_DIR` names another folder.

The app links `@aztec-foundation/react-native` and `@aztec-foundation/bb.js` from the foundation checkout (`package.json`).

## Give the app a network

The engine's settings are the web wallet's Vite variables, renamed `EXPO_PUBLIC_*`, in `packages/mobile/.env.local`. Expo reads the file when it bundles the app, and git ignores it. For staging, they are the ones the web wallet's staging previews build with (`.github/workflows/ci-web-wallet-preview.yml`). The node's key is the `Preview` environment's `WEB_WALLET_PREVIEW_NODE_API_KEY` variable. The L1 RPC is the `WEB_WALLET_L1_RPC_URL` secret, or the `Preview` environment's `WEB_WALLET_PREVIEW_L1_RPC_URL` variable when the secret is unset:

```sh
EXPO_PUBLIC_NETWORK=testnet
EXPO_PUBLIC_CONFIG_PROFILE_URL=https://cdn.staging.zk.money/profiles/v6/current.json
EXPO_PUBLIC_CONFIG_EXPECTED_PROFILE_ID=staging-v6
EXPO_PUBLIC_PASSKEY_ENVIRONMENT=staging
EXPO_PUBLIC_NODE_API_KEY=…
EXPO_PUBLIC_L1_RPC_URL=…
```

`EXPO_PUBLIC_PASSKEY_ENVIRONMENT` picks the passkey domain. Without `EXPO_PUBLIC_L1_RPC_URL`, the engine reads L1 through the profile's RPC, a public node that has pruned older event logs, and sign-in fails right after the passkey answers. The key ships in the app's bundle, as it ships in the web wallet.

`EXPO_PUBLIC_RN_SMOKE=true` builds the smoke test (`src/smoke`), as `money.zk.mobile.rnsmoke`, in place of the wallet.

## Run it on a simulator

You need Xcode, CocoaPods (`brew install cocoapods`) and a bootstrapped checkout (`pnpm bootstrap build:mobile-engine-deps` at the repository root).

```sh
cd packages/mobile
pnpm install
pnpm start
```

Then build and start the app from a second terminal:

```sh
pnpm ios
```

Metro serves this machine only, which a simulator reaches and an iPhone does not.

After a change to `app.config.ts` or the app's native dependencies, such as its fonts, run `pnpm exec expo prebuild --platform ios --clean` before you build.

## Browse the design system

The screens are built from the app's own design system, `@obsidion/mobile-ds` in `packages/design/mobile`. It is a member of this folder's pnpm root, so `pnpm install` here links it. [Its README](../design/mobile/README.md) has the rules. `pnpm -r typecheck` and `pnpm -r test` check the app and its design system together. To see every component in Storybook, start Metro with `pnpm storybook` in place of `pnpm start`, then open the app.

## Sign in with a passkey

The app has two builds, and `APP_VARIANT` picks one when `ios/` or `android/` is generated. `staging`, the default, is `money.zk.mobile.staging` and asks for passkeys of `staging.zk.money`. `store` is `money.zk.mobile`, the App Store build, and asks for passkeys of `auth.zk.money`. [The mobile app](../../docs/mobile/README.md#signing-in) explains how.

iOS shows the passkey sheet only when two things name each other:

- **The domain names the app.** `https://<domain>/.well-known/apple-app-site-association` lists the build's ID, such as `YL5MS3Z639.money.zk.mobile.staging` (the Apple team, then the bundle ID), under `webcredentials`. [The hosting doc](../../iac/docs/web-wallet-hosting.md) says how each domain serves that file.
- **The app names the domain.** `ios.associatedDomains` in `app.config.ts` lists `webcredentials:<domain>`.

## Run it on an iPhone

A simulator holds none of your passkeys, so signing in to an account of yours takes a phone.

1. Sign Xcode in to the Apple team that `app.config.ts` names (Settings, then Accounts). Xcode creates the app's ID and its provisioning profile on that team, with the Associated Domains capability the passkey sheet needs.
2. Give the app staging's settings, as [Give the app a network](#give-the-app-a-network) says.
3. Connect and unlock the phone, then build a release version onto it:

   ```sh
   pnpm exec expo run:ios --configuration Release --device
   ```

   A release build carries its own JavaScript, so it needs no Metro. On a checkout without `ios/`, the command generates it from `app.config.ts` first.

After step 2, `pnpm bootstrap:mobile` from the repository root bootstraps the checkout and runs step 3.

## Build the store version

The store build, `APP_VARIANT=store`, is the one App Store Connect takes. It cannot sign in yet: no build signs in on mainnet while the engine cannot pay mainnet's fees ([why](../../docs/mobile/README.md#where-keys-rest)).

1. Give the app mainnet's settings in `.env.local`. The `prod` target (`targets/prod.json`) gives the network, the profile and the profile's ID. The deploy workflow (`.github/workflows/deploy-new-version.yml`) gives the passkey environment, `production`, and the node's key from its `WEB_WALLET_NODE_API_KEY` secret.
2. Generate `ios/` for that build:

   ```sh
   APP_VARIANT=store pnpm exec expo prebuild --platform ios --clean
   ```

3. Archive `ios/zkmoney.xcworkspace` in Xcode, signed for distribution by the team. No pipeline does this yet.

## Run it on Android

You need the Android SDK with the NDK that React Native names (`ndkVersion` in `node_modules/react-native/gradle/libs.versions.toml`), Java 17 or later, and a bootstrapped checkout. [The Android app](../../docs/mobile/android.md) explains how the Android side differs.

1. Generate `android/` from `app.config.ts`:

   ```sh
   pnpm exec expo prebuild --platform android
   ```

2. Build and start the app on a connected phone or a running emulator, with Metro started as above:

   ```sh
   pnpm android
   ```

   Or build a release APK, which carries its own JavaScript and needs no Metro. The foundation's prebuilt libraries are `arm64-v8a` only, so build that ABI alone:

   ```sh
   cd android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a
   ```

   The APK is `android/app/build/outputs/apk/release/app-release.apk`. `adb install` puts it on a phone.

A release build signs with the key that `ZKM_KEYSTORE_FILE`, `ZKM_KEYSTORE_PASSWORD`, `ZKM_KEY_ALIAS` and `ZKM_KEY_PASSWORD` name in `~/.gradle/gradle.properties` (`plugins/withReleaseSigning.js`), and with the debug key without them. Staging gives its passkeys only to a build signed with the team's staging key ([why](../../docs/mobile/android.md#signing-in)).

The sandbox's services listen on `localhost`, which an emulator or a phone does not reach. `adb reverse` forwards each port the engine and Metro use:

```sh
for port in 8080 8083 8545 8081; do adb reverse tcp:$port tcp:$port; done
```

The native module's JVM unit tests, such as the signing policy's, need no phone. Run them from `android/`:

```sh
./gradlew :wallet-engine:testDebugUnitTest
```

## Send and request

Send and Receive on the Wallet page open the Send and Receive pages ([what they do](../../docs/mobile/README.md#what-the-app-does), [what the page does](../../docs/mobile/README.md#paying-and-requesting)). A send or a paylink needs a build that signs in with a passkey, such as a staging build on a phone ([why](../../docs/mobile/README.md#signing-a-payment)). A sandbox build can look a name up and make a request link.

A link opens in the network's web wallet. For a sandbox build, name a local one with `EXPO_PUBLIC_LINK_ORIGIN=http://localhost:5173` in `.env.local`.

## Sign in on a sandbox build

iOS cannot ask for a passkey under the sandbox's `localhost`. A development build on a sandbox signs in with a test passkey's recorded answer instead.

1. Record the answer of the passkey that owns a sandbox account. It is a `PasskeyAssertion` (`packages/mobile-engine/src/protocol.ts`) as JSON: what `navigator.credentials.get` returns on a `localhost` page when asked with the wallet's two PRF salts. Its bytes are hex, and its credential id is base64url. A Playwright run with Chrome's virtual authenticator can sign up in the web wallet and record the answer in the same tab.
2. Put it in `packages/mobile/.env.development.local`. Git ignores the file, and Expo reads it only for a development bundle:

   ```sh
   EXPO_PUBLIC_TEST_PASSKEY='{"credentialId":"…","userHandle":"…","authenticatorData":"…","clientDataJSON":"…","signature":"…","prfFirst":"…","prfSecond":"…"}'
   ```

   Without `userHandle` the app cannot show the account's name.

3. Start Metro again (`pnpm start`) and reload the app. Metro serves this machine only because a development bundle carries the answer.

The answer holds the keys to its account. Record it from a sandbox account you can throw away. The app uses it only when iOS cannot be asked for a passkey, and a release build never reads it.

## Working on it

- `ios/` and `android/` are generated by `expo prebuild` and are not committed. Native code lives in `modules/wallet-engine`, and native settings in `app.config.ts`.
- An upload to App Store Connect needs a build number it has not seen, which `expo prebuild` takes from the clock. Run `pnpm exec expo prebuild --platform ios --clean` before each archive ([the store build's settings](../../docs/mobile/README.md#the-store-builds-settings)).
- Add a dependency with `pnpm exec expo install <package>`, which picks the version the Expo SDK supports.
- Expo changes its APIs with each SDK. Read the docs for the SDK in `package.json` (`https://docs.expo.dev/versions/v<major>.0.0/`) before using one.
- The app icon, the launch screens' tile and the Play listing's graphics are rendered from `assets/brand-tile.svg`. After changing it, run `pnpm brand:render` and commit the images it writes ([the store build's settings](../../docs/mobile/README.md#the-store-builds-settings)).
- `pnpm typecheck` and `pnpm test` run without Xcode. CI runs neither yet.
- `pnpm test:swift` runs the XCTests in `modules/wallet-engine/ios/Tests`, which cover the native module's Foundation-only logic. It uses `swift test` where Swift is installed, as on a Mac with Xcode, and Docker's `swift:6.0-noble` image elsewhere. A test file's sources are listed in `scripts/test-swift.mjs`.
