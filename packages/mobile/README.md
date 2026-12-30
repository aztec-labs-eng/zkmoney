# zk.money mobile app

An Expo app for iOS and Android. It runs the web wallet's engine as a page in a web view that never shows, and draws its screens in React Native. [The mobile app](../../internal-docs/mobile/README.md) explains the design.

This package is not a member of the monorepo's pnpm workspace. It has its own `pnpm-workspace.yaml` and lockfile, so run `pnpm` from this folder.

## Run it on a simulator

You need Xcode, CocoaPods (`brew install cocoapods`) and a bootstrapped checkout (`pnpm bootstrap` at the repository root).

1. Build the page. Its settings are the web wallet's Vite variables, read from `packages/mobile-engine/.env.local`. For a local sandbox (`pnpm sandbox:up`), which the simulator reaches at `localhost`:

   ```sh
   cd packages/mobile-engine
   printf 'VITE_NETWORK=sandbox\nVITE_CONFIG_PROFILE_URL=http://localhost:8083/profiles/sandbox.json\nVITE_CONFIG_EXPECTED_PROFILE_ID=sandbox\n' > .env.local
   cd ../.. && pnpm build:mobile-engine
   ```

2. Install the app's dependencies and copy the page into its native module:

   ```sh
   cd packages/mobile
   pnpm install
   pnpm engine:sync
   ```

3. Start Metro, then build and start the app from a second terminal:

   ```sh
   pnpm start
   ```

   ```sh
   pnpm ios
   ```

   Metro serves this machine only, which a simulator reaches and an iPhone does not.

After a change to the page, repeat `pnpm build:mobile-engine` and `pnpm engine:sync`, then build the app again.

After a change to `app.config.ts` or the app's native dependencies, such as its fonts, run `pnpm exec expo prebuild --platform ios --clean` before you build. Without that, an `ios/` folder from before the change may not load the fonts.

The page checks the node against L1 through the profile's L1 RPC, which is the sandbox's anvil at `localhost:8545`. `VITE_L1_RPC_URL` names another one.

To inspect the page, open Safari's Develop menu and pick the simulator. Only a debug build allows it.

## Browse the design system

The screens are built from the app's own design system, `@obsidion/mobile-ds` in `packages/design/mobile`. It is a member of this folder's pnpm root, so `pnpm install` here links it. [Its README](../design/mobile/README.md) has the rules. `pnpm -r typecheck` and `pnpm -r test` check the app and its design system together. To see every component in Storybook, start Metro with `pnpm storybook` in place of `pnpm start`, then open the app.

## Prove natively

The app makes a transaction's proof natively when its build holds the native prover's framework, and the page makes it with bb.js when it does not. [The mobile app](../../internal-docs/mobile/README.md#proving) explains how.

1. Build the framework, from the repository root. It needs an Apple silicon Mac, and a first build takes about four minutes:

   ```sh
   pnpm --filter @obsidion/mobile-prover build:xcframework v6
   ```

2. Copy it into the app's native module, and have CocoaPods link it:

   ```sh
   cd packages/mobile
   pnpm prover:sync
   cd ios && pod install
   ```

3. Build the app again. The page's state then reports `prover: "native"`.

The app proves in normal mode. A debug build takes low memory mode from a launch argument, to try it on a simulator. The app must start anew, because it reads the argument once:

```sh
xcrun simctl launch --terminate-running-process booted money.zk.mobile.staging -ZKMProverLowMemory YES
```

A release build, such as the one [Run it on an iPhone](#run-it-on-an-iphone) installs, ignores the argument and proves in normal mode.

The framework sets the app's minimum iOS, which `app.config.ts` (`ios.deploymentTarget`) and the module's podspec name ([why](../../internal-docs/mobile/README.md#proving)).

## Sign in with a passkey

The app has two builds, and `APP_VARIANT` picks one when `ios/` or `android/` is generated. `staging`, the default, is `money.zk.mobile.staging`. It runs on the dev tier, the Aztec testnet and Sepolia, and asks for passkeys of `dev.zk.money`, which it shares with the dev web wallet at `wallet.dev.zk.money`. `production` is `money.zk.mobile`, the App Store build, and asks for passkeys of `auth.zk.money` ([Build the production version](#build-the-production-version)). A page built for the build's domain asks iOS for a passkey. [The mobile app](../../internal-docs/mobile/README.md#signing-in) explains how.

1. Give the page dev's settings, in `packages/mobile-engine/.env.dev.local`: copy `packages/mobile-engine/.env.dev.example`. They are the ones the dev web wallet builds with (`targets/dev.json`), except the link origin, the node's key and the L1 RPC. The key and the RPC are the app's own, in repository secrets separate from the web wallet's: `MOBILE_STAGING_NODE_API_KEY` holds the app's staging gateway key, for the same Aztec testnet node, and `MOBILE_STAGING_L1_RPC_URL` a Sepolia L1 RPC:

   ```sh
   VITE_NETWORK=testnet
   VITE_CONFIG_PROFILE_URL=https://cdn.dev.zk.money/profiles/v6/current.json
   VITE_CONFIG_EXPECTED_PROFILE_ID=dev-v6
   VITE_PASSKEY_ENVIRONMENT=dev
   VITE_LINK_ORIGIN=https://wallet.dev.zk.money
   VITE_NODE_API_KEY=…
   VITE_L1_RPC_URL=…
   ```

   Git ignores the file. `VITE_PASSKEY_ENVIRONMENT` picks the passkey domain, which the build writes to `passkey.json` beside the page, where the app reads it. `VITE_LINK_ORIGIN` makes the page's paylinks and request links open the dev web wallet, one of the hosts that open the app, in place of the testnet's default, `wallet.staging.zk.money`.

   Without `VITE_L1_RPC_URL`, the page reads L1 through the dev profile's RPC, a public node that has pruned older event logs. Sign-in scans L1 event logs that are days old, so it then fails right after the passkey answers, with "Something went wrong."

   The L1 RPC's key must allow the app's origins: `app`, which is how Alchemy reads the iOS page's `zkm-engine://app`, and `appassets.androidplatform.net`, the Android page's. A key with no origin allowlist works too. The web wallet's key allows only the web wallet's origin, so it answers the app with a 403 and no CORS headers, and the app says "zk.money can't reach the network". The EAS build refuses to build the staging page while `MOBILE_STAGING_L1_RPC_URL` is empty.

2. Build the page in that mode, once its dependencies are built (`pnpm build:mobile-engine`):

   ```sh
   cd packages/mobile-engine && pnpm build --mode dev
   ```

3. Copy the page into the app and build the app again, as above.

iOS shows the passkey sheet only when two things name each other:

- **The domain names the app.** `https://<domain>/.well-known/apple-app-site-association` lists the build's ID, such as `YL5MS3Z639.money.zk.mobile.staging` (the Apple team, then the bundle ID), under `webcredentials`. [The hosting doc](../../iac/docs/web-wallet-hosting.md) says how each domain serves that file.
- **The app names the domain.** `ios.associatedDomains` in `app.config.ts` lists `webcredentials:<domain>`.

The app creates no passkey: one must already exist for the domain, on the phone or in its password manager.

## Run it on an iPhone

A simulator holds none of your passkeys, so signing in to an account of yours takes a phone.

1. Sign Xcode in to the Apple team that `app.config.ts` names (Settings, then Accounts). Xcode creates the app's ID and its provisioning profile on that team, with the Associated Domains capability the passkey sheet needs.
2. Build the page for dev and copy it into the app, as [Sign in with a passkey](#sign-in-with-a-passkey) says.
3. Connect and unlock the phone, then build a release version onto it:

   ```sh
   pnpm exec expo run:ios --configuration Release --device
   ```

   A release build carries its own JavaScript, so it needs no Metro. On a checkout without `ios/`, the command generates it from `app.config.ts` first.

After step 1, `pnpm bootstrap:mobile:staging` from the repository root bootstraps the checkout and runs steps 2 and 3. Add `--prover` to also build the [native prover](#prove-natively).

## Build the production version

The production build, `APP_VARIANT=production`, is the one App Store Connect takes. It runs a mainnet page and asks for passkeys of `auth.zk.money`. It signs in only through the phone's passkey sheet, never with a recorded answer ([why](../../internal-docs/mobile/README.md#where-keys-rest)). On Android, `auth.zk.money` names the production build, with the keys Google Play signs it with, since #4284 merged on 2026-11-27 ([why](../../internal-docs/mobile/android.md#signing-in)).

1. Give the page mainnet's settings, in `packages/mobile-engine/.env.mainnet.local`. They are the web wallet's production settings. The `prod` target (`targets/prod.json`, as `packages/tooling/deployctl` resolves it) gives the network, the profile and the profile's ID. The deploy workflow (`.github/workflows/deploy-new-version.yml`) gives the passkey environment. The node's key is the app's own production gateway key, which the repository secret `MOBILE_PRODUCTION_NODE_API_KEY` holds, separate from the web wallet's:

   ```sh
   VITE_NETWORK=mainnet
   VITE_CONFIG_PROFILE_URL=https://cdn.zk.money/profiles/v6/current.json
   VITE_CONFIG_EXPECTED_PROFILE_ID=prod-v6
   VITE_PASSKEY_ENVIRONMENT=production
   VITE_NODE_API_KEY=…
   VITE_L1_RPC_URL=…
   ```

   Git ignores the file. The key ships in the page. The L1 RPC must answer for event logs back to the Oxide deployment's first block, as the web wallet's production RPC does. The EAS build reads it from the `MOBILE_PRODUCTION_L1_RPC_URL` secret and refuses to build the production page without it. Without `VITE_L1_RPC_URL`, the page reads the profile's, a public node that answers for the last 9,000 blocks or so, about 30 hours, and refuses older event logs. Every read of older logs then fails, such as the deposit replay's and the registered rail's, and on dev the same kind of node fails the sign-in itself (above).

2. Build the page in that mode and copy it into the production build:

   ```sh
   cd packages/mobile-engine && pnpm build --mode mainnet
   cd ../mobile
   APP_VARIANT=production pnpm engine:sync
   ```

   `engine:sync` refuses a page whose passkey domain the build does not name, so a staging page cannot enter the production build.

3. Build it on EAS with the `production` profile:

   ```sh
   pnpm dlx eas-cli@27.11.0 build --platform ios --profile production
   ```

   This build carries the page this checkout built. For a build that a tester gets, let the release workflow build the page and the app instead ([Release a build on EAS](#release-a-build-on-eas)).

## Release a build on EAS

EAS builds the release versions and sends them to the testers. [The mobile app](../../internal-docs/mobile/README.md#releasing-the-app) explains how, and what each part guards.

1. Start the release workflow, "Mobile — EAS build", on the commit to release:
   - **On a pull request,** add one of its labels. `eas-staging-build` and `eas-production-build` build that variant for both platforms. `eas-staging-submit` and `eas-production-submit` also send both builds to the testers. A label that ends in `-ios` or `-android`, such as `eas-staging-submit-ios`, builds that platform alone. To run a label again, remove it and add it again.
   - **On a branch,** once the workflow is on `main`: open Actions, then "Mobile — EAS build", and pick the build, the platforms, and whether to send them to the testers. From a checkout:

     ```sh
     gh workflow run mobile-eas.yml --ref claude/mobile-app-revival-53e3aa -f variant=staging -f platform=all -f submit=true
     ```

     GitHub offers a workflow this way only from `main`.

2. The run builds the wallet page from the commit, and stops there unless each endpoint the page calls answers the app ([Check a page before a release](#check-a-page-before-a-release)). It takes the native prover from GitHub's cache when an earlier run compiled the same pin, scripts and sources, and compiles it otherwise. Then it starts the EAS build and waits for it. Compiling the Android libraries can take 80 minutes, so after a prover change EAS can start an hour and a half into the run. The summary links each build on expo.dev, lists the hashes of the page and the prover it shipped, and names the run that compiled the prover.

3. With sending on, EAS sends the iOS build to TestFlight, where the team's internal testers can install it once App Store Connect has processed it, and the Android build to the Play internal testing track. Anything further, such as external testers, production or App Review, stays a step by hand.

`eas build --profile staging` from a checkout makes the same build from that checkout's page and prover. Use the workflow for every build a tester gets: only its builds come from a known commit.

### Check a page before a release

The page calls its L1 RPC, the Aztec node, the config profile, the Oxide manifest, the account service and the usage proxy from the app's own origins: `zkm-engine://app` on iOS and `https://appassets.androidplatform.net` on Android. An endpoint that allows only the web wallet's origin refuses the app, and the app says it can't reach the network, as both release builds did on 2026-11-30. So the release workflow runs `scripts/check-endpoints.mts` on the page it built, and the EAS build starts only when no check fails. From each of the two origins, the check sends each endpoint a request the page sends it:

- **L1 RPC:** a CORS preflight, an `eth_chainId` that must name the profile's L1, a batched request, since viem batches the page's, and an `eth_getLogs` over 10,000 blocks, the narrowest range the page's log scans fall back to when an RPC refuses a wider one. It starts where those scans start, at the first block of the earliest deployment the Oxide manifest lists on the profile's rollup, which is never later than the block the deposit replay starts at. Each must come back as a result the page can read, not a refused origin, a plan's range limit or a refusal to read old blocks.
- **Aztec node:** a preflight that must allow `x-api-key`, and `node_getNodeInfo` with the page's key.
- **Config profile and Oxide manifest:** the page's own GETs.
- **Account service:** the preflight before each of the sign-up's POSTs, which must allow the signature header the gated ones carry.
- **Usage proxy:** an event with no name, which the API refuses with a 400 and doesn't store, but whose answer must name the origin. A problem here only warns for now: a refused event loses usage data and error reports, but the app still works. Production's usage proxy doesn't name the app's origins until [#4641](https://github.com/aztec-labs-eng/zkmoney/pull/4641) is deployed there, and this check becomes a failure once it is.

Each problem names the endpoint's host and the origin. The check prints no URL or key, even one an endpoint's error message repeats, and on a runner it masks both before its first request. It retries an endpoint once after a 5xx, a 429 or a JSON-RPC rate limit. zk.money's edge refuses a few regions outright, New York among them, whatever the origin. From there the check warns that it couldn't check that endpoint, and doesn't fail. GitHub's runners ran from Virginia, Chicago and Iowa in the 2026-12-01 probes.

To check a page built by hand, such as a staging page built on a Mac, run this from `packages/mobile`. It needs Node 24 and nothing installed, and exits with 1 when a check fails:

```sh
node scripts/check-endpoints.mts --page ../mobile-engine/dist
```

Without `--page`, it reads the shell's `VITE_*` variables, as the page's build does.

### Set up EAS once

These steps hold secrets, so the person who holds the team's Apple and Google accounts runs them, from `packages/mobile` in a checkout of the branch.

1. **The project.** The Expo account that `app.config.ts` names as `owner` owns the project, and `extra.eas.projectId` is its ID. The repository secret `EXPO_TOKEN` holds a robot token of that account, which the workflow builds with. The repository secrets `MOBILE_STAGING_NODE_API_KEY` and `MOBILE_PRODUCTION_NODE_API_KEY` hold the node gateway keys of the staging and production pages, and `MOBILE_STAGING_L1_RPC_URL` and `MOBILE_PRODUCTION_L1_RPC_URL` their L1 RPCs. They are the app's own, separate from the web wallet's, and the workflow stops when a secret its page needs is empty.
2. **iOS.** EAS makes the distribution certificate and each app ID's App Store provisioning profile through the team's App Store Connect API key. The key needs the Admin role, or App Manager with access to Certificates, Identifiers and Profiles. With the key in `EXPO_ASC_API_KEY_PATH`, `EXPO_ASC_KEY_ID` and `EXPO_ASC_ISSUER_ID`, and `EXPO_APPLE_TEAM_ID=YL5MS3Z639`, run `pnpm dlx eas-cli@27.11.0 credentials -p ios` for each build profile, and set up the same key there as the App Store Connect API key for submissions. Set up that submit key with the three `EXPO_ASC_*` variables unset: answer No when EAS offers to log in to Apple, then give the key's path, its ID and its issuer ID. With them set, EAS asks for an Apple ID login to look up the issuer ID. Each submit profile's `ios.ascAppId` in `eas.json` is the app's Apple ID in App Store Connect.
3. **Android.** Each variant's upload key goes to EAS from the computer that keeps it. Run `pnpm dlx eas-cli@27.11.0 credentials -p android`, pick the build profile, then "Keystore: Manage everything needed to build your project" and "Set up a new keystore". Answer No to "Generate a new Android Keystore?", then give the keystore's absolute path, its password, the key's alias and the key's password:
   - **`staging`:** `~/zkmoney-keys/zkmoney-staging.jks`, alias `staging`, whose certificate's SHA-256 is `FA:AA:FD:87:…:CA:D6`.
   - **`production`:** `~/zkmoney-keys/zkmoney-store-upload.jks`, whose certificate's SHA-256 is `85:22:D2:81:…:23:ED:43`.

   Do this before the first Android build. EAS makes up a keystore for an app that has none when it builds without a person, and Play refuses a bundle that key or any other wrong key signs, so the workflow stops while the key EAS holds for the app is not the one whose SHA-256 is the variant's `uploadCertificate` in `app.config.ts`.

   Then, under "Google Service Account", upload the Google service account key for Play Store submissions. The account needs the Release manager permission on both apps in Play Console.
4. **Google Play.** Google's API cannot make an app's first upload, so each Play app takes its first build by hand ([Release it on Google Play](#release-it-on-google-play)).

## Run it on Android

You need the Android SDK with the NDK that React Native names (`ndkVersion` in `node_modules/react-native/gradle/libs.versions.toml`), Java 17 or later, and a bootstrapped checkout. [The Android app](../../internal-docs/mobile/android.md) explains how the Android side differs.

1. Build the page and copy it into the app, as in [Run it on a simulator](#run-it-on-a-simulator). `pnpm engine:sync` copies it into both sides of the native module.
   To prove natively, build the prover's Android libraries and copy them in too. The build needs an Apple silicon Mac or Linux on x86_64. Without them the page proves with bb.js.

   ```sh
   pnpm --filter @obsidion/mobile-prover build:android v6
   cd packages/mobile && pnpm prover:sync
   ```

2. Generate `android/` from `app.config.ts`:

   ```sh
   pnpm exec expo prebuild --platform android
   ```

3. Build and start the app on a connected phone or a running emulator, with Metro started as above:

   ```sh
   pnpm android
   ```

   Or build a release APK, which carries its own JavaScript and needs no Metro. `-PreactNativeArchitectures` builds only the ABIs a phone needs: `arm64-v8a` for a phone, `x86_64` for an emulator.

   ```sh
   cd android && ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a,x86_64
   ```

   The APK is `android/app/build/outputs/apk/release/app-release.apk`. `adb install` puts it on a phone.

From the repository root, `pnpm bootstrap:mobile:android:staging` bootstraps the checkout, runs steps 1 and 2, and installs a release build on the connected phone. Add `--prover` to also build the native prover. Set `ZKM_RELEASE_STORE_FILE` and `ZKM_RELEASE_KEY_ALIAS` first, as in [Release it on Google Play](#release-it-on-google-play), and the build signs with that key and can sign in on dev. The command asks for the keystore's password. It stops first when `ANDROID_HOME` does not name the Android SDK, or when neither `JAVA_HOME` nor `java` gives a JDK 17 or later.

Both builds sign with the debug key that `expo prebuild` writes to `android/app/debug.keystore`, which every React Native project shares, unless a release build is given the release key ([Release it on Google Play](#release-it-on-google-play)). A build from EAS signs with the upload key EAS holds ([Release a build on EAS](#release-a-build-on-eas)). A build signed with the debug key cannot sign in on dev, whose passkeys Android gives the app only when the team's staging key signed it ([why](../../internal-docs/mobile/android.md#signing-in)).

The sandbox's services listen on `localhost`, which an emulator or a phone does not reach. `adb reverse` forwards each port the page and Metro use:

```sh
for port in 8080 8083 8545 8081 5090 5160 5170 5171; do adb reverse tcp:$port tcp:$port; done
```

The last three are the account service, the resolver and the relayer's enclave of a sandbox started with `PORT_OFFSET=100` ([Sign in on a sandbox build](#sign-in-on-a-sandbox-build)).

To inspect the page, open `chrome://inspect` in Chrome on the computer the phone is connected to. Only a debug build allows it. The page's errors are in logcat, under the tag `WalletEngine`, and so is a line for each native proof, in a release build too ([what it says](../../internal-docs/mobile/android.md#proving)).

A debug build takes low memory mode from its launch intent. The app must start anew, so that the activity gets the new intent:

```sh
adb shell am start -S -n money.zk.mobile.staging/.MainActivity --ez ZKMProverLowMemory true
```

The native module's JVM unit tests, such as the signing policy's, need no phone. Run them from `android/`:

```sh
./gradlew :wallet-engine:testDebugUnitTest
```

### Release it on Google Play

Google Play takes an Android App Bundle (AAB) signed with the app's upload key. Each build has its own, and `app.config.ts` names its SHA-256 as the build's `uploadCertificate`:

- **Staging**, `money.zk.mobile.staging`, uploads with the team's staging key, `FA:AA:FD:87:…:CA:D6`. It is also the key Play signs the staging app with on each phone.
- **Production**, `money.zk.mobile`, uploads with the production upload key, `85:22:D2:81:…:23:ED:43`. Play signs the production app with keys Google generates and holds ([why](../../internal-docs/mobile/android.md#google-play)).

1. Build the page and the prover's Android libraries, and copy both into the app, as above. For the production build, build the page in mainnet mode and copy it with `APP_VARIANT=production pnpm engine:sync`, as in [Build the production version](#build-the-production-version).
2. Generate `android/` anew for the build you release. Its `versionCode` is the minute of this prebuild, and Play refuses a versionCode it already has, so each upload needs its own prebuild:

   ```sh
   APP_VARIANT=staging pnpm exec expo prebuild --platform android --clean
   ```

   For the production build, set `APP_VARIANT=production`.

3. Name the key, in the shell that builds. A release build signs with it once all four settings are set. With none of them set, it signs with the debug key. With only some, Gradle stops and names the missing ones. With all four, Gradle also stops unless the key's certificate is the build's `uploadCertificate`, so the staging key can never sign a production build.

   ```sh
   export ZKM_RELEASE_STORE_FILE="$HOME/zkmoney-keys/zkmoney-staging.jks" ZKM_RELEASE_KEY_ALIAS=staging
   printf 'Keystore password: '; read -rs ZKM_RELEASE_STORE_PASSWORD; echo
   printf 'Key password: '; read -rs ZKM_RELEASE_KEY_PASSWORD; echo
   export ZKM_RELEASE_STORE_PASSWORD ZKM_RELEASE_KEY_PASSWORD
   ```

   For the production build, the store file is `$HOME/zkmoney-keys/zkmoney-store-upload.jks` and the alias is `upload`. Its key password is the keystore password. Give the store file as an absolute path: Gradle reads a relative one from `android/app`, and expands no `~`. Gradle properties of the same names work too, such as in `~/.gradle/gradle.properties`, but that file keeps the passwords in plain text.

4. Build the bundle:

   ```sh
   cd android && ./gradlew bundleRelease -PreactNativeArchitectures=arm64-v8a,x86_64
   ```

   The bundle is `android/app/build/outputs/bundle/release/app-release.aab`.

5. Check the key that signed it. The SHA-256 must be the build's `uploadCertificate`:

   ```sh
   keytool -printcert -jarfile app/build/outputs/bundle/release/app-release.aab | grep SHA256
   ```

6. Upload it to the internal testing track in Play Console. A new app's first upload sets its app signing key, and Play allows a change only until a release reaches open testing or production. The staging app's key is the staging key: before its first upload, on the Play app signing page, choose Change key and give Play a copy of the staging key with Google's PEPK tool, as the page says. The production app keeps Play's default, keys that Google generates.

When the key is on another computer than the build, build without it, then sign the bundle where the key is. Remove the debug key's signature first, so that the bundle has one signer:

```sh
zip -d app-release.aab 'META-INF/*'
jarsigner -keystore ~/zkmoney-keys/zkmoney-staging.jks -signedjar zk-money-staging.aab app-release.aab staging
keytool -printcert -jarfile zk-money-staging.aab | grep SHA256
```

For the production build, sign with `-keystore ~/zkmoney-keys/zkmoney-store-upload.jks` and the alias `upload`.

## Send and request

Send and Receive on the Wallet page open the Send and Receive pages ([what they do](../../internal-docs/mobile/README.md#what-the-app-does), [what the page does](../../internal-docs/mobile/README.md#paying-and-requesting)). A send or a paylink needs a build that signs in with a passkey, such as a staging build on a phone, or with a software passkey, which a sandbox build on a simulator or an emulator has ([why](../../internal-docs/mobile/README.md#signing-a-payment)).

A link opens in the network's web wallet. For a sandbox build, name a local one when building the page:

```sh
VITE_LINK_ORIGIN=http://localhost:5173 pnpm build
```

## Try the demo

The demo is a sample account in the app's memory, for App Review and for walking the screens without an account ([how it works](../../internal-docs/mobile/README.md#the-demo)). On the welcome, press and hold the title for 2 seconds until the phone taps, then let go: "Money that moves privately" on a first run, "Welcome back, @tag" or "Choose an account". The sheets over it hold the same way: "No wallet for this passkey" or "No zk.money passkey on this phone". Leave the demo from the menu.

It runs on every build and network, the production build included, with no passkey and no funds. Payments to @unlucky-lou fail on purpose.

## Sign in on a sandbox build

Neither iOS nor Android can ask for a passkey under the sandbox's `localhost`. On a simulator or an emulator, a development build uses a software passkey instead, a P-256 key that the app keeps itself ([on iOS](../../internal-docs/mobile/README.md#a-software-passkey), [on Android](../../internal-docs/mobile/android.md#a-software-passkey)). Nothing needs setting:

1. Start the sandbox with `PORT_OFFSET=100 pnpm sandbox:up`. The offset moves the account service off port 5060, which the page's web view refuses to connect to.
2. Build the page for the sandbox and start the app, as [Run it on a simulator](#run-it-on-a-simulator) or [Run it on Android](#run-it-on-android) says.
3. Tap Create an account, then Create @tag in the alert that stands in for the passkey sheet. Log in and each payment show an alert too. Cancel answers as a closed passkey sheet does.

A software passkey can't be a backup passkey, and deleting the app deletes it. A build on a real phone has none.

### Sign in with a recorded answer

A development build can also log in with a test passkey's recorded answer, such as to open an account made in the web wallet, or on a real phone. It can't sign up or pay with one. While one is set, the app uses it in place of software passkeys.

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
- An upload to App Store Connect needs a build number it has not seen, which `expo prebuild` takes from the clock. Run `pnpm exec expo prebuild --platform ios --clean` before each archive ([the production build's settings](../../internal-docs/mobile/README.md#the-production-builds-settings)). An upload to Google Play needs a new `versionCode` in the same way, from `pnpm exec expo prebuild --platform android --clean`. An EAS build runs its own prebuild, so it needs neither ([Release a build on EAS](#release-a-build-on-eas)).
- Add a dependency with `pnpm exec expo install <package>`, which picks the version the Expo SDK supports.
- Expo changes its APIs with each SDK. Read the docs for the SDK in `package.json` (`https://docs.expo.dev/versions/v<major>.0.0/`) before using one.
- The app icon, the launch screens' tile and the Play listing's graphics are rendered from `assets/brand-tile.svg`, and the staging build's icons from it and `assets/staging/staging-band.svg`. After changing either, run `pnpm brand:render` and commit the images it writes ([the production build's settings](../../internal-docs/mobile/README.md#the-production-builds-settings)).
- `pnpm typecheck` and `pnpm test` run without Xcode, and CI3 runs `pnpm test`. The tests live under `test/`, each at the path its source file has under `src/`: `test/logic/sheet/sheet.test.ts` covers `src/logic/sheet/sheet.ts`. `pnpm test` runs only `test/`, and `test/testLayout.test.ts` fails on a test left under `src/`.
- `pnpm test:swift` runs the XCTests in `modules/wallet-engine/ios/Tests`, which cover the native module's Foundation-only logic. It uses `swift test` where Swift is installed, as on a Mac with Xcode, and Docker's `swift:6.0-noble` image elsewhere. A test file's sources are listed in `scripts/test-swift.mjs`.
