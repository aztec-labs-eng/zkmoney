---
title: The Android app
---

# The Android app

The Android app is the same Expo app as the iOS one, built for Android. It runs the same engine, the same bridge and the same screens ([the mobile app](./README.md)). Only the native module differs: `modules/wallet-engine/android` is the Kotlin side of the module whose Swift side is in `ios/`. It follows the iOS module's rules, and this page says how each one holds on Android and where Android differs.

The app's Android package follows its build, as the iOS bundle ID does (`APP_VARIANT` in `app.config.ts`): `money.zk.mobile.staging` for the staging build, the default, and `money.zk.mobile` for the production build. It needs Android 9 (API 28), the first that Credential Manager serves passkeys on.

## The engine

The engine runs in the app's Hermes, as on iOS ([the engine's host](./README.md#the-engines-host)). `EngineHost.kt` relays the engine's messages and the app's requests, and `WalletEngineModule.kt` exposes `configure`, `engineMessage` and `engineReply`.

The foundation's prebuilt native libraries are `arm64-v8a` only, so a build names that ABI alone (`reactNativeArchitectures`).

A debug build is one Android marks `debuggable`, which no store build is. It stands where iOS's `DEBUG` does: it allows logging, and it lets the app's JavaScript sign in.

## Signing in

The module signs in as the iOS module does ([signing in](./README.md#signing-in)). Kotlin picks a random challenge, asks for a passkey of the build's domain with the wallet's two PRF salts, which the engine hands it through `configure`, and hands the answer to the engine's `signIn` (`PasskeyPrompt.kt`). The engine runs in the app's JavaScript, so the PRF outputs pass through it. It asks through Android's Credential Manager (androidx.credentials 1.6). From Android 14 the passkey provider the phone's owner chose answers. Before Android 14, Google Play services does.

- **Android shows a domain's passkeys only to an app the domain names.** The domain's Digital Asset Links file, `https://<domain>/.well-known/assetlinks.json`, must list the app's package and the SHA-256 fingerprint of the key that signed it, under the relation `delegate_permission/common.get_login_creds`. Like the iOS file, it gives that app full passkey authority over every account on the domain.
- **Staging's file** is generated from `iac/apex/environment.tf` on `main` (`android_apps`). For this app it names the staging build's id, `money.zk.mobile.staging`, with the fingerprint of the team's staging signing key. The staging build has that id, so it signs in on staging once it is signed with the team's staging key. A build signed with the debug key that `expo prebuild` writes never can: every React Native project shares that key, so no domain should name it. A build from Google Play carries Play's app signing key, not the key EAS uploaded it with, so that is the key the file must name ([signing](./README.md#releasing-the-app)).
- **Production's file**, `auth.zk.money`'s, names the production build, `money.zk.mobile`, with the three keys Google Play signs it with ([Google Play](#google-play)). #4284 added them, and it merged on 2026-11-27. That day the live file and Google's Digital Asset Links API both listed the three fingerprints, under `get_login_creds` and `handle_all_urls`. No production build has signed in through it yet.
- **The PRF outputs depend on the provider.** Credential Manager hands the `prf` extension to the provider, and Google Password Manager answers it. An answer with no PRF output is one the page's passkey-web gates refuse.
- **The client data names the app, not a web origin.** Android writes `android:apk-key-hash:` and the signing key's hash as the client data's origin. As far as the page's code and the account contract show, neither reads the origin. The contract reads the challenge at byte 36 of the client data and takes at most 319 bytes of it. The challenge sits at byte 36 when the client data starts with its type and then its challenge, as browsers write it. Payments from a Pixel 7a have gone through on staging ([signing a payment](#signing-a-payment)), so the contract accepted the client data Android wrote.

On 2026-11-17, Théo's Pixel 7a (Android 16) signed in on staging with a staging build signed with the team's staging key, using a Google Password Manager passkey made at the staging web wallet. So Google Password Manager returns PRF outputs through Credential Manager. The cloud test phone has no Google account, so it holds no passkey.

## Creating a passkey

The module creates a passkey under the iOS module's rules ([creating a passkey](./README.md#creating-a-passkey)), in `PasskeyCreator.kt`. A screen sends `createPasskey` through `requestCreating`, which accepts no other method. While that request runs, the page may ask for one passkey within two minutes, and only while the app's activity is in front. If the creation gave no PRF outputs, the page may then read that passkey's PRF once. Kotlin refuses a second request while one runs, a read of any other passkey, and a creation or a read at any other time.

- **Kotlin picks what the passkey is created with.** It picks a random 32-byte challenge, and takes the domain and both PRF salts from `configure`, as for a sign-in. The page writes only the name and the handle. Kotlin asks Credential Manager with a `CreatePublicKeyCredentialRequest` in WebAuthn JSON: user verification required, a platform authenticator only, a discoverable passkey, ES256 alone and no attestation, as the web wallet asks. The salts go under `extensions.prf.eval`. Android needs a name to show for the domain, and iOS asks with none, so the name is the domain itself.
- **The answer goes to the page as the reply to its own message**, never through the app's JavaScript. Kotlin turns the attestation object and the client data from base64url into hex. The credential id stays base64url. The PRF outputs come from `clientExtensionResults.prf.results`. The attachment is included when Android names one.
- **The read** asks Credential Manager for the new passkey alone, with the same salts and a new random challenge.
- **The new passkey signs from then on.** When `createPasskey` succeeds, Kotlin keeps the new passkey's id as the one that signs, as a sign-in does.
- **A closed sheet creates nothing.** Kotlin replies `null`, and the page ends the request as `aborted`.
- **A release build refuses `signIn` and `createPasskeyFromRecord`** through the plain `request`, so its JavaScript never carries a passkey's answer.

No screen calls `requestCreating` yet. On 2026-11-17, a debug build on Théo's Pixel 7a, signed with the staging key, created a passkey through it, called by hand from Metro's inspector. One sheet came up, so Google Password Manager gives the PRF outputs at creation. The page accepted the answer, so passkey-web's route, provider, backup and PRF checks passed.

These have not run on a phone:

- **The PRF read**, which runs only when a creation gives no PRF outputs. The person then confirms a second time.
- **A sign-up and a payment with the new passkey.** No screen asks for a passkey, and nothing opens an account with it ([what the app does](./README.md#what-the-app-does)).

A failed creation leaves the passkey on the phone, where the person deletes it in their passkey provider, such as Google Password Manager. passkey-web's phone route refuses a new passkey whose answer names no attachment, and that passkey stays on the phone too.

## Signing a payment

The module signs a payment under the iOS module's rules ([signing a payment](./README.md#signing-a-payment)), in `PaymentSigner.kt`. A screen sends a payment through `requestSigned`, which allows the page one signature for that request, for two minutes at most. Only the passkey that signed in signs, and the sheet comes up only while the app's activity is in front. Kotlin asks Credential Manager for that passkey alone, with the transaction's hash as the challenge, and hands its signature to the page. A closed sheet sends nothing.

The page can ask while the app's activity is not in front: behind the notification shade, or with the app in the background. Kotlin then waits instead of refusing:

- **It takes the payment's one signature at once,** before it waits, so a second request is refused at once.
- **It shows the sheet when the app's current activity is resumed again.** It follows that activity's lifecycle, and when Android destroys the activity to make it again, it follows the new one. The page's request stays pending while it waits, and nothing shows.
- **Waiting does not extend the window.** A signature still waiting when the two minutes run out is refused, and no sheet comes up when the app returns.
- **The wait belongs to its payment.** A signature whose confirmed request ended while it waited is refused, even when another payment was confirmed since. That payment's own signature still gets its sheet.

Each refusal says "no confirmed payment is waiting for a signature", as a request outside the window does. The rule sits in `SigningWindow` (`PaymentSigner.kt`), which has no Android types.

`requestSigned` takes only the requests the page's signing policy names, as on iOS ([a flow on the bridge](./README.md#a-flow-on-the-bridge)). `SigningPolicy.kt` takes the engine's `signedRequests` through `configure`. A request whose entry is `true` signs. An action request signs only when its params are a JSON object whose `action` is the entry's string. Kotlin refuses any other request with "`<method>` takes no signature." When the policy isn't a JSON object, or has an entry that is neither `true` nor a string, the app has no policy and no request signs. A debug build logs the reason to logcat under the tag `WalletEngine`.

The account contract verifies that signature over the client data Android wrote ([signing in](#signing-in)). Théo's Pixel 7a has paid on staging since 2026-11-17. On 2026-11-17, a build that also held the parked leave notice (#4149) showed Android's notification dialog just before a payment's signature. The passkey sheet came up once he allowed it, and the payment went through.

The policy and the signing window have JVM unit tests, which need no phone or emulator. The window's tests run its eight cases on virtual time. Run them from `packages/mobile/android` once `expo prebuild` has generated it:

```sh
./gradlew :wallet-engine:testDebugUnitTest
```

## Proving

The engine proves as on iOS ([proving](./README.md#proving)), on the foundation's native barretenberg (`libaztec_bb.so`). A foreground service keeps the app running for a payment, for about 3 minutes once the app leaves ([leaving the app](#leaving-the-app)).

## Leaving the app

The module tells the page where the app is, and keeps the page's work running while the app is away, as the iOS module does ([leaving the app](./README.md#leaving-the-app)). `AppLifecycle.kt` mirrors `AppLifecycle.swift`. Android has no background task like iOS's, so the module keeps the app running with a foreground service, `WorkService.kt`.

- **The app's process says where the app is.** The module watches `ProcessLifecycleOwner`. When the app's last activity leaves the screen, the module sends `onEngineLifecycle` with `background`, and with `foreground` when the app is back. It does not watch the activity, because a passkey sheet pauses the activity while the app stays open. A page that loads hears where the app is with its first state, as on iOS.
- **Work holds the service.** The page's work holds it, from its `{ kind: "work", body: "start" }` to its `"end"`. When the app leaves while a hold is open, the module starts the service. It stops the service when the app returns, or when the last hold ends. A hold that opens while the app is away starts the service too. So a payment made with the app open runs no service and shows no notification.
- **The service is a `shortService`** (Android 14 and later). Android gives it about 3 minutes, asks no permission for its type, and calls the service's `onTimeout` when the time runs out, as iOS calls a background task's expiration handler. The module then stops the service and calls `lifecycle` with `expired`. The holds stay open, so the next time the app leaves, the service starts again with fresh time, as iOS renews a background task when the app returns. Two other types were rejected. `dataSync` is meant for moving data, needs a permission for its type and, from Android 15, gets 6 hours a day. `specialUse` needs a justification that Google Play reviews.
- **The service starts when the app leaves, not when the work starts.** Android counts a short service's time from the moment it comes to the foreground, so a service started with the work would spend its 3 minutes while the app is still open. Android lets an app start a foreground service while it leaves the screen, because it is coming from a state the person could see. Once the app has been away for a while, Android refuses, and the page hears `expired` at once.
- **Before Android 14 there is no short service.** The service runs as a foreground service with no type, and ends itself after 3 minutes, as Android 14 would end it.
- **Its notification has no words yet.** Android requires one for a foreground service. It sits on a channel named for the app, at low importance, silent, with the app's icon, and it opens the app when tapped. Its words wait for a redesign. #4149 would post the leave notice there, and it is parked until the core works on both platforms. From Android 12, Android shows it only once the service has run for 10 seconds, so a short trip out of the app shows nothing.
- **The app does not ask to post notifications.** From Android 13, an app shows notifications only once the person allows them (`POST_NOTIFICATIONS`). Without that, Android still runs the service, and lists the app in its list of running apps.
- **Google Play asks about the service.** The module's manifest declares the service and `FOREGROUND_SERVICE`, which the app's manifest takes in. Before a release, the Play Console's App content page asks for the app's foreground service types.

`AppLifecycle` has JVM unit tests beside the signing policy's, run the same way ([signing a payment](#signing-a-payment)).

On 2026-11-17, Théo's Pixel 7a ran the service in a staging release build of #4174, which also holds two parked PRs: #4149's leave notice and #4174's links. A payment with the app open started no service. On a trip of about 20 seconds out of the app, and on one of 4 minutes, the service ran as a `shortService` from the moment the app left. The proof finished while the app was away, in about 12 seconds. The service stopped within 5 seconds of it, once the node had the transaction and the payment's hold ended, before the app came back, and the payment went through. A payment holds the service until the node has its transaction, apart from the proof's own hold, so a slow node keeps the service running after the proof. The 3-minute limit, `onTimeout` and the service before Android 14 have not run.

## Links

A tapped paylink, request link, pay link or connect link on a host the build names opens the app, whether it was running or not, as on iOS ([links](./README.md#links)). Android calls these app links. The link goes from Android to the page, and the app's JavaScript hears only the page's reply.

- **Each host has its own intent filter.** `app.config.ts` gives `MainActivity` one `autoVerify` filter per host, for the pages that host's Digital Asset Links and `apple-app-site-association` name: `/p`, `/r`, `/connect` and `/pay/<tag>` on the apex, and `/link`, `/p`, `/request`, `/r`, `/connect` and `/pay/<tag>` on the wallet host. Android joins every `<data>` in a filter, so one filter for both hosts would also open the wallet's pages on the apex. The production build names `zk.money` and `wallet.zk.money`, and the staging build `staging.zk.money` and `wallet.staging.zk.money`. `/claim` stays in the browser.
- **No custom scheme.** Any app can claim a custom scheme, and a paylink's fragment is a bearer secret. The config names no `scheme`, and Expo writes none: in a prebuild of each build on 2026-11-28, every `<data>` in the manifest was `https`. `src/release.test.ts` checks the config.
- **Android checks each host.** From Android 12, Android opens the app for a host only when `https://<host>/.well-known/assetlinks.json` lists the build's package and signing key under `delegate_permission/common.handle_all_urls`. It fetches each host's file when the app is installed, without redirects. Android 9 to 11 verify the app's hosts only when every `autoVerify` host verifies, and otherwise ask the person to pick the app or the browser. Both staging hosts verify. On 2026-11-28 both production hosts answered 404 for the file, so until #4175's asset links are applied a production build's links open the browser on Android 12 and later, and ask on Android 9 to 11. A host that doesn't verify can still be turned on under the app's Open by default settings.
- **Receiving.** The module's `WalletEnginePackage` adds `AppLinkListener` to the activity (`AppLinks.kt`). It takes a cold start's link from the launch intent in `onCreate`, and a running app's from `onNewIntent`, because `MainActivity` is `singleTask`. It keeps the link only when it is an https link on `zk.money` or a subdomain, holds it in `LinkInbox.kt`, and emits `onLink` with no payload. It takes the link out of the intent first, so React Native's `Linking`, which reads the same intent after it, never sees it. A task reopened from Recents, and an activity made again after Android ended the app's process, carry the first link again, so the listener skips both. Expo hands its listeners no new intent while the app's JavaScript still loads, so a second link tapped then is lost.
- **The page reads it.** `WalletLinks.open()`, `done()` and `openInBrowser()` work as on iOS, and the app's JavaScript (`src/logic/links/opened.ts`) is the same on both.
- **The browser takes it by name.** A plain view intent would open a verified link in the app again, so `openInBrowser()` names the phone's default browser, or, when there is none, asks Android for a browser alone. If the same link comes back within five seconds, the app drops it.
- **Nothing logs a link.** No code logs the URL, the intent's data or the intent.

`LinkInbox` has JVM unit tests beside the signing policy's, run the same way ([signing a payment](#signing-a-payment)).

On Théo's Pixel 7a on 2026-11-17, a staging release build of the earlier links branch (#4174), whose receiving and browser code this module keeps, verified both staging hosts. Links on each, tapped while the app ran and from a cold start, reached the app with no chooser and then Chrome, Back from Chrome returned to the app without opening it again, and `/claim` opened Chrome alone. The app's process logged no fragment. The inbox that holds a link for the page, and the page's reply, have not run on a phone.

## Where keys rest

The PXE's data and the wallet database sit under `files/aztec/` in the app's data. The page encrypts both with a key the app keeps on the phone, as on iOS ([Where keys rest](./README.md#where-keys-rest)).

- **The key** is 32 random bytes that the module saves in the app's `no_backup/` folder, encrypted with an AES key of the Android Keystore (`StoreKey.kt`). The Keystore key cannot leave the phone, and Android deletes it with the app. Unlike the iOS key, it opens while the phone is locked, so a page that boots then does not wait.
- **Backups and transfers.** The app sets `allowBackup` to false, so Android backs nothing up to the cloud. Android 12 and later still copy an app's data to a new phone in a device-to-device transfer. The module's data extraction rules leave `files/aztec/` out of both, and its full-backup rules do the same on Android 11 and earlier (`res/xml/`, merged into the app's manifest). Android never copies `no_backup/`, so a copy of the databases that got through anyway would be ciphertext without its key.
- **The kept account** ([Opening without the passkey](./README.md#opening-without-the-passkey)) sits in `no_backup/kept-account-wrapped`, sealed with AES-GCM under a fresh key that an RSA-2048 key pair of the Keystore wraps with OAEP, `zkm-kept-account-wrap`, in StrongBox on a phone that has one (`KeptAccount.kt`). The pair cannot leave the phone. Its private key opens only after a check of a strong fingerprint or face on each use (`setUserAuthenticationParameters(0, AUTH_BIOMETRIC_STRONG)`, or `setUserAuthenticationValidityDurationSeconds(-1)` on Android 9 and 10), only while the phone is unlocked, and Android makes it unusable when a fingerprint or face is added or all are removed (`setInvalidatedByBiometricEnrollment`). Sealing needs only the public key, so keeping the record asks the person nothing; a pair Android made unusable is made again before the next seal. The check is `BiometricPrompt` with the private key's cipher as its `CryptoObject` (`UnlockPrompt.kt`): "Open zk.money", the @tag under it, and "Use passkey" as its other button. The module asks `BiometricManager.canAuthenticate(BIOMETRIC_STRONG)` before each read and each write: a phone with no strong fingerprint or face keeps no record, and a record the Keystore no longer opens is deleted. The first launch of this build deletes `no_backup/kept-account` and its key, `zkm-kept-account`, which earlier builds kept without a check. Android deletes all of them on uninstall and on clear data, and never copies `no_backup/`.
- **A new key.** When the saved key is gone, or the Keystore no longer opens it, the module makes a new one, and the page deletes the databases it cannot open with it and syncs again. Builds of the Android host before this one kept the databases in the clear, and the page deletes those the same way at its first boot.

The data sits in the app's credential-encrypted storage, which Android can read only once the phone has been unlocked since it started. Outside `app_webview/`, the remembered account's @tag and credential ID sit in the app's `SharedPreferences`. The rules let a device-to-device transfer copy them, so the new phone greets the same account. They read no balance and move no money ([Where keys rest](./README.md#where-keys-rest)), so the app signs in on mainnet, as on iOS.

On 2026-11-18, Théo's Pixel 7a passed the encryption's checks on a staging build:

- **A fresh install** signed in and paid.
- **On disk**, `no_backup/store-key` was 60 bytes. No store file had a SQLite header or held the name of a contact added for the check.
- **A log out and back in** wrote a new key, and the page opened new stores under it.
- **An update over a build that kept the databases in the clear** deleted them, and the page opened encrypted ones.

A device-to-device transfer and an update from one encrypted build over another have not run, at Théo's word.

## What was measured

A probe app checked the web view before the module was written, on the cloud test phone: a Pixel 7 image of Android 14 for x86_64 (`sdk_gphone64_x86_64`), with Android System WebView 152.0.7977.88, 6 cores and 8 GB. It served its page as the module does, with COOP, COEP and CORP, once also with `Document-Isolation-Policy: isolate-and-require-corp`.

| Check | Result |
| --- | --- |
| `isSecureContext` | true |
| `crossOriginIsolated`, with or without `Document-Isolation-Policy` | false |
| `typeof SharedArrayBuffer` | `undefined` |
| `WebViewFeature.CROSS_ORIGIN_ISOLATED_ALLOWLIST` | not supported |
| A shared `WebAssembly.Memory` | created |
| Posting it to a worker | refused: "SharedArrayBuffer transfer requires self.crossOriginIsolated" |
| A wasm module with shared memory and atomics | validates and runs on the page's thread |
| A classic worker and a module worker | start |
| `fetch` and `importScripts` in a worker | served by the module |
| A worker started from a worker, from a blob URL | starts |
| A worker started from a worker, from a script URL | fails to load |
| OPFS from the page | reads and writes |
| `createSyncAccessHandle` in a worker, which the PXE's store uses | reads and writes |
| `navigator.storage.persist()` | false |
| Storage quota | 8,590 MB |
| A 2 GiB wasm memory | allocated |

A release build of the module, with the page built for staging, then reached the app's sign-in screen on the same phone. The app shows that screen only once the page reports a ready wallet, so the page booted its wallet against staging on one thread.

A release build with the native prover's `x86_64` library also reached the sign-in screen there, and logged `native prover v6 loaded`. A probe app on the same phone called the library's `prove` directly, as `ChonkProver.kt` does, on one of the parity test's transactions ([the result](./native-prover.md#what-is-missing)).

On Théo's Pixel 7a (Android 16, arm64), staging payments have proved through the app's handler with the `arm64-v8a` library, in normal memory mode: in 12.49 seconds on 2026-11-17, the first proof on arm64, and in 10.98 seconds on 2026-11-18. Each downloaded the 16 MiB CRS, and its time includes the download: `proof ok in 10.98 s, normal memory mode, 80096 bytes, 63456 compressed, CRS downloaded 4 files, 16777216 bytes`. Low memory mode has not run on a phone.

On 2026-11-23, a staging release build of the Hermes engine, signed with the team's staging key, ran the smoke test, signed in and paid on an Android phone.

## Large screens

The app is laid out for a phone held upright, and `app.config.ts` locks it to portrait. Android 16 ignores that lock on a large screen, one whose shorter side is at least 600 dp, such as a tablet or an opened foldable. There an app that targets Android 16 (API 36), as this one does through Expo SDK 58, fills the display in any orientation, whatever its manifest says about orientation, aspect ratio and resizing ([behavior changes](https://developer.android.com/about/versions/16/behavior-changes-16#adaptive-layouts)). So the app opts out for now.

- **The opt-out.** `plugins/withAndroidLargeScreens.js` sets `android.window.PROPERTY_COMPAT_ALLOW_RESTRICTED_RESIZABILITY` to `true` in the generated manifest's `<application>`, in the staging and the production build alike. Android then keeps the portrait lock on a large screen. When that screen is wider than it is tall, Android letterboxes the app in compatibility mode: the app keeps a phone's upright shape, and bars fill the rest of the display ([device compatibility mode](https://developer.android.com/guide/practices/device-compatibility-mode#opt_out)). On a large screen held upright, the app fills the display at its full width. A phone and a foldable's cover screen are under 600 dp, so nothing changes there.
- **What it doesn't stop.** A person can still pick another aspect ratio for the app in the device's settings, and the device's maker can still apply its own overrides. In a desktop window, Android ignores the portrait lock anyway and may scale the window.
- **Play stops taking updates of a letterboxed app in April 2027.** From then, an app must meet Play's baseline for foldables, Adaptive ready, to publish or update on Google Play, and an Adaptive ready app is never letterboxed ([Android Developers Blog, 2026-11-18](https://developer.android.com/blog/posts/google-play-adaptive-quality-standards), [adaptive app quality](https://developer.android.com/docs/quality-guidelines/adaptive-app-quality)). So the app has to stop letterboxing before its first update after April 2027.
- **API 37 ends the opt-out.** The property does nothing for an app that targets Android 17 (API 37). The same post says Play requires API 37 for new apps and updates from August 2027, with no day given, and Play's [target API level page](https://support.google.com/googleplay/android-developer/answer/11926878) doesn't list that date yet. An Expo SDK that targets API 37 ends the opt-out as soon as the app moves to it, which may come sooner.
- **An adaptive single column replaces it.** The large-screen plan's tier 2 lays the app out in one column that fits any window, which meets Adaptive ready, and removes the opt-out and its plugin.

## Google Play

Google Play takes the app as a bundle (AAB) and builds each phone's APK from it. It signs that APK with the app's **app signing key**. The bundle itself is signed with the **upload key**, which only shows Play who uploaded it.

- **The staging app's app signing key is the team's staging key.** Staging's Digital Asset Links name that key's fingerprint, so only an app it signs gets staging's passkeys ([signing in](#signing-in)). Play gives a new app keys that Google generates, whose fingerprints staging's file would then need too. So the staging app's key was changed to the staging key on Play's app signing page (Change key), with a copy of the key that Google's PEPK tool encrypts for Play. Play allows that change only until a release reaches open testing or production. The same key is the app's upload key. Android updates an app only with one signed by the same key and only to a higher versionCode, so a build from Play and a staging build signed by hand can replace each other, the higher versionCode replacing the lower.
- **The production app's app signing keys are Google's.** The production app, `money.zk.mobile`, keeps Play's default for a new app: quantum-ready hybrid signing, with keys that Google generates and holds ([Play App Signing](https://support.google.com/googleplay/android-developer/answer/9842756)). An APK that Play builds carries three of them, as `apksigner` reads them from version 29928062's signed universal APK. Its v3 block, which Android 9 to 16 checks, is signed by an RSA key, `1C:B8:1F:17:…:77:E4:FA`. Its v3.2 block, which Android 17 and higher checks, is signed by a second RSA key, `7F:46:6C:AB:…:78:A0:3D`, and an ML-DSA key, `4F:E5:AC:52:…:59:B5:9F`. Play's Digital Asset Links snippet lists only the first, but Play's page says to register all three, so `auth.zk.money`'s file needs all three (#4284). Whether Android 17 checks the v3.2 keys against that file is untested, and listing them covers it. The production app's upload key, `85:22:D2:81:…:23:ED:43`, is a separate key that only shows Play who uploaded a bundle, and Google can reset it. Nobody can export Google's keys, so every production build reaches phones through Play. To hand one out elsewhere, download Play's signed universal APK of that version.
- **A release build signs with the key that Gradle is given.** `plugins/withAndroidRelease.js` adds a release signing config to the generated `android/app/build.gradle`. It reads four Gradle properties, or else environment variables, when Gradle runs: `ZKM_RELEASE_STORE_FILE`, `ZKM_RELEASE_STORE_PASSWORD`, `ZKM_RELEASE_KEY_ALIAS` and `ZKM_RELEASE_KEY_PASSWORD`. So no password is written into `android/`. With none of them set, a release build signs with the debug key, as before. With only some, Gradle stops and names the missing ones. With all four, Gradle also stops unless the key's certificate has the SHA-256 that `app.config.ts` names as the variant's `uploadCertificate`, so settings meant for one variant never sign another, and the staging key never signs a production build. A prebuild with `--no-clean`, which edits the existing `android/` instead of generating it anew, replaces the check that an earlier prebuild wrote, so `android/` generated for one variant never keeps that variant's upload certificate for another. The plugin fails the prebuild on a signing block without both of its markers, as an older prebuild wrote it, since it can't tell whether that block checks the key; the same prebuild with `--clean` generates `android/` anew. It also fails the prebuild when Expo's template no longer signs its release build with the debug key.
- **A build's versionCode is the minute of its prebuild.** Play refuses a versionCode it already has, and Android updates an app only to a higher one. `app.config.ts` sets `android.versionCode` to the whole minutes since 1970 in UTC, from the same minute as iOS's build number, so two prebuilds a minute apart never collide: a prebuild at 10:30 UTC on 2026-11-25 gives 29,926,710. iOS's `YYYYMMDDHHmm` is over Play's cap of 2,100,000,000, while a count of minutes stays under it until the year 5962. `versionName` is the app's `version`, as on iOS. A build from before this rule has versionCode 1, so every later build updates it.
- **The internal testing track reaches testers within minutes,** and Play may not review its releases. A new app's first bundle is uploaded by hand in Play Console. Testers join through the track's opt-in link.

The app's README has [the steps to build and sign a bundle](../../packages/mobile/README.md#release-it-on-google-play).

## Run it

The app's README has [the steps to build it for Android](../../packages/mobile/README.md#run-it-on-android).
