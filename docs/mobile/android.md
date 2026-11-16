---
title: The Android app
---

# The Android app

The Android app is the same Expo app as the iOS one, built for Android. It runs the same engine page, the same bridge and the same screens ([the mobile app](./README.md)). Only the native module differs: `modules/wallet-engine/android` is the Kotlin side of the module whose Swift side is in `ios/`. It follows the iOS module's rules, and this page says how each one holds on Android and where Android differs.

The app's Android package is `money.zk.mobile`. It needs Android 9 (API 28), the first that Credential Manager serves passkeys on.

## The web view

The module owns one `WebView` for the life of the process (`EngineHost.kt`). Reloading the app's JavaScript makes a new module, which takes over the same web view, as on iOS.

- **It serves the page at `https://appassets.androidplatform.net/`.** Android reserves that host for an app's own content. The web view hands the module every request to it (`shouldInterceptRequest`), and the module answers with the page's file from the app's assets, with the same cross-origin headers the iOS scheme handler sends (`EnginePage.kt`). An https page is a secure context, so it has OPFS. Every other request goes to the network.
- **The page is not cross-origin isolated.** Android's WebView does not support `Cross-Origin-Opener-Policy`, so `crossOriginIsolated` stays false whatever the headers say, and the page has no `SharedArrayBuffer`. bb.js then loads its single-threaded build, and the state reports `threads: false`. The page still boots, simulates and stores as it does on iOS. Proving on one thread is what this costs, which [the native prover](./native-prover.md) removes.
- **It sits in the activity's window, one pixel wide and almost transparent**, behind the app's views, and takes no touches. A web view in no window counts as hidden, and Chromium throttles a hidden page's timers. When Android makes the activity again, as after it ended the activity in the background, the module moves the web view to the new one.
- **It refuses every navigation away from its own origin** (`shouldOverrideUrlLoading`).
- **It hears messages only from the page's own main frame.** The page posts through `window.webkit.messageHandlers`, as on iOS, so it runs the same code on both. On Android the module installs those handlers itself, before the page's scripts run, over a channel that the web view gives only to frames of the page's origin (`addWebMessageListener`, `addDocumentStartJavaScript`). The module drops a message from any other frame.
- **The app's requests** reach the page's `zkmEngine.request` through `evaluateJavascript`, and the reply comes back on the same channel. A request still waiting when a page loads, or when the page's process dies, fails as on iOS.
- **Its user agent already names a phone.** bb.js has phone settings only for an iPhone, so the page gets the settings the web wallet gets in Chrome on Android: a 4 GiB wasm memory maximum and the desktop SRS size.
- **Chrome can inspect it only in a debug build**, from `chrome://inspect`. A debug build also writes the page's console errors and the loads that failed to logcat, under the tag `WalletEngine` and marked `[wallet page]`.
- **When Android ends the web view's renderer** to free memory, the module destroys that web view, because a web view whose renderer died cannot load again. It tells the app the page has no state, and boots the page in a new web view, where the PXE opens the data it saved.

A debug build is one Android marks `debuggable`, which no store build is. It stands where iOS's `DEBUG` does: it allows inspection and logging, and it lets the app's JavaScript sign in.

The module needs a web view with `WEB_MESSAGE_LISTENER` and `DOCUMENT_START_SCRIPT`. On a phone whose Android System WebView lacks either, the module refuses to start the page and says to update it.

### Cross-origin isolation later

androidx.webkit 1.18 adds `Profile.setCrossOriginIsolatedAllowlist`. With a `Document-Isolation-Policy` header on the page, it gives an allowlisted origin `SharedArrayBuffer` on a web view that supports it. The module uses neither yet, for two reasons:

- The test phone's WebView 152 does not support it, so nothing could check it. Chromium enables it from WebView 153.
- bb.js starts its proving threads from inside a worker. On WebView 152, a worker could start a worker from a blob URL but not from a script URL, so isolation alone might not give bb.js its threads.

Turning it on is one profile call and one header, once a phone with WebView 153 or later shows bb.js proving on several threads. The allowlist lets the page use those APIs in a renderer it may share with other content, which Android otherwise refuses. The page is the app's own, and loads no third party's frames.

## Where keys rest

The PXE's data and the wallet database sit in the web view's storage, under `app_webview/` in the app's data. The page encrypts both with a key the app keeps on the phone, as on iOS ([Where keys rest](./README.md#where-keys-rest)), and asks for it over the same channel as its other messages, so only the page's own main frame gets it.

- **The key** is 32 random bytes that the module saves in the app's `no_backup/` folder, encrypted with an AES key of the Android Keystore (`StoreKey.kt`). The Keystore key cannot leave the phone, and Android deletes it with the app. Unlike the iOS key, it opens while the phone is locked, so a page that boots then does not wait.
- **Backups and transfers.** The app sets `allowBackup` to false, so Android backs nothing up to the cloud. Android 12 and later still copy an app's data to a new phone in a device-to-device transfer. The module's data extraction rules leave `app_webview/` out of both, and its full-backup rules do the same on Android 11 and earlier (`res/xml/`, merged into the app's manifest). Android never copies `no_backup/`, so a copy of the databases that got through anyway would be ciphertext without its key.
- **A new key.** When the saved key is gone, or the Keystore no longer opens it, the module makes a new one, and the page deletes the databases it cannot open with it and syncs again. Builds of the Android host before this one kept the databases in the clear, and the page deletes those the same way at its first boot.

The data sits in the app's credential-encrypted storage, which Android can read only once the phone has been unlocked since it started. The app refuses to sign in on mainnet, as on iOS.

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

## Run it

The app's README has [the steps to build it for Android](../../packages/mobile/README.md#run-it-on-android).
