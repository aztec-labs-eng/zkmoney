# 🔍 Comprehensive JSI Installation Logging

## Overview

Added extensive logging to debug JSI installation process. All logs are prefixed with their source
for easy filtering.

---

## Log Prefixes

| Prefix          | File             | Purpose                   |
| --------------- | ---------------- | ------------------------- |
| `[AppDelegate]` | `AppDelegate.mm` | iOS app lifecycle         |
| `[BBNativeJSI]` | `BBNativeJSI.mm` | Native JSI module         |
| `[native.ts]`   | `native.ts`      | JavaScript initialization |

---

## Expected Log Flow (Success Case)

### 1. **App Launch** (AppDelegate.mm)

```
[AppDelegate] 🚀 Application launching...
[AppDelegate]    Launch options: {...}
[AppDelegate] 📦 Calling super didFinishLaunchingWithOptions...
[AppDelegate] 📦 Super returned: YES
[AppDelegate] 🔍 Checking for BBNativeJSI class...
[AppDelegate] ✅ BBNativeJSI class found: BBNativeJSI
[AppDelegate]    Class responds to @selector(moduleName): YES
[AppDelegate] ✅ Application launch complete
```

### 2. **Module Creation** (BBNativeJSI.mm)

```
[BBNativeJSI] 📋 requiresMainQueueSetup called, returning YES
[BBNativeJSI] 🎯 init called - module instance being created
[BBNativeJSI] ✅ Module instance created successfully
```

### 3. **Bridge Setup** (BBNativeJSI.mm)

```
[BBNativeJSI] 🌉 setBridge: called
[BBNativeJSI]    Bridge pointer: 0x...
[BBNativeJSI]    Bridge class: RCTCxxBridge
[BBNativeJSI]    Is RCTCxxBridge: YES
[BBNativeJSI]    Runtime pointer: 0x...
[BBNativeJSI]    Runtime available: YES
[BBNativeJSI] ✅ Bridge stored in _bridge
```

### 4. **JavaScript Initialization** (native.ts)

```
[native.ts] 🚀 Initializing Barretenberg Native Module...
[native.ts]    Timestamp: 2025-11-02T...
[native.ts]    Platform: ios
[native.ts] 📋 Total native modules available: 82
[native.ts] 🔍 BB/Native modules: ['BBNativeJSI']
[native.ts] 🔍 BBNativeJSI module: ✅ FOUND
[native.ts] ✅ BBNativeJSI module loaded successfully
[native.ts] 📋 Available methods: ['install', ...]
[native.ts] 📋 Method count: 1
[native.ts] 🔍 install method type: function
[native.ts] 🔍 install is function: true
```

### 5. **JSI Installation** (JavaScript calls native)

```
[native.ts] 🔧 Calling BBNativeJSI.install() synchronously...
[native.ts]    This should trigger native install() method
```

### 6. **Native Install Execution** (BBNativeJSI.mm)

```
[BBNativeJSI] 🚀 install() called from JavaScript (BLOCKING SYNCHRONOUS)
[BBNativeJSI]    Thread: <NSThread: 0x...>{number = 1, name = main}
[BBNativeJSI]    Is main thread: YES
[BBNativeJSI]    _bridge pointer: 0x...
[BBNativeJSI]    _bridge is nil: NO
[BBNativeJSI]    _bridge class: RCTCxxBridge
[BBNativeJSI] ✅ Bridge is available, checking runtime...
[BBNativeJSI]    cxxBridge pointer: 0x...
[BBNativeJSI]    cxxBridge.runtime pointer: 0x...
[BBNativeJSI] ✅ Runtime is available!
[BBNativeJSI]    jsiRuntime pointer: 0x...
[BBNativeJSI]    callInvoker available: YES
[BBNativeJSI] 📦 Calling installJSIBindings...
[BBNativeJSI] 📦 Installing JSI bindings on globalThis.__bbnative
[BBNativeJSI] ✅ Successfully installed JSI bindings on globalThis.__bbnative!
[BBNativeJSI] 🎉 JSI is ready for zero-copy ArrayBuffer operations
```

### 7. **JavaScript Confirms Success** (native.ts)

```
[native.ts] 📊 install() returned: true
[native.ts] 📊 install() took: 5 ms
[native.ts] 📊 install() return type: boolean
[native.ts] ✅ JSI bindings installed successfully!
[native.ts]    Native side should have logged installation details
[native.ts] ✅ Using native module: BBNativeJSI
```

### 8. **JSI Fast-Path Detection** (native.ts)

```
[native.ts] 🔍 Checking for JSI fast-path (immediate check)...
[native.ts]    globalThis.__bbnative: ✅ EXISTS
[native.ts]    __bbnative type: object
[native.ts]    __bbnative keys: ['acirProveAztecClient', 'srsInitSrs', ...] ...
[native.ts]    acirProveAztecClient: function
[native.ts]    JSI available (immediate): ✅ YES
[native.ts] 🎉 JSI fast-path available (zero-copy) - IMMEDIATE!
```

---

## Failure Scenarios & Diagnostics

### Scenario 1: Bridge is nil

```
[BBNativeJSI] 🚀 install() called from JavaScript (BLOCKING SYNCHRONOUS)
[BBNativeJSI]    _bridge pointer: 0x0
[BBNativeJSI]    _bridge is nil: YES
[BBNativeJSI] ❌ Bridge is nil - cannot install JSI
[BBNativeJSI]    This usually means:
[BBNativeJSI]    1. setBridge: was never called (Bridgeless mode?)
[BBNativeJSI]    2. Module was created but not properly initialized
```

**Diagnosis**: `setBridge:` was never called. Check if:

- Module is properly registered with `RCT_EXPORT_MODULE`
- App is running in Bridgeless mode
- Module is being created before bridge initialization

### Scenario 2: Runtime is nil

```
[BBNativeJSI] ✅ Bridge is available, checking runtime...
[BBNativeJSI]    cxxBridge.runtime pointer: 0x0
[BBNativeJSI] ❌ Runtime is nil - JSI not ready yet
[BBNativeJSI]    This usually means:
[BBNativeJSI]    1. JavaScript engine hasn't initialized yet
[BBNativeJSI]    2. install() was called too early
```

**Diagnosis**: JavaScript engine not ready. Try:

- Calling `install()` later in app lifecycle
- Adding a retry mechanism
- Checking if Hermes is properly configured

### Scenario 3: Module not found

```
[native.ts] ❌ Neither BBNativeJSI nor BBNative found!
[native.ts]    Available BB modules: []
[native.ts] ❌ No native module available!
```

**Diagnosis**: Module not registered. Check:

- Pod install completed successfully
- Module is compiled and linked
- `RCT_EXPORT_MODULE` is present
- Class name matches expected name

### Scenario 4: JSI not detected

```
[native.ts] 🔍 Checking for JSI fast-path (immediate check)...
[native.ts]    globalThis.__bbnative: ❌ NOT FOUND
[native.ts]    JSI available (immediate): ❌ NO
[native.ts] ⏳ JSI not available yet, will check again in 100ms...
[native.ts] 🔍 Checking for JSI fast-path (delayed check after 100ms)...
[native.ts]    globalThis.__bbnative: ❌ NOT FOUND
[native.ts]    JSI available (delayed): ❌ NO
[native.ts] ⚠️  Using legacy Promise bridge (number[] conversion)
```

**Diagnosis**: JSI installation failed. Check native logs for:

- `install()` return value
- Bridge/runtime availability
- Any errors during `installJSIBindings`

---

## Filtering Logs

### View all JSI-related logs:

```bash
# iOS Simulator
xcrun simctl spawn booted log stream --predicate 'processImagePath contains "walletmobile"' --style compact | grep -E '\[BBNativeJSI\]|\[native\.ts\]|\[AppDelegate\]'
```

### View only errors:

```bash
xcrun simctl spawn booted log stream --predicate 'processImagePath contains "walletmobile"' --style compact | grep -E '❌|⚠️'
```

### View only success messages:

```bash
xcrun simctl spawn booted log stream --predicate 'processImagePath contains "walletmobile"' --style compact | grep '✅'
```

---

## Key Checkpoints

| Checkpoint         | Log to Look For                                        | Expected Value |
| ------------------ | ------------------------------------------------------ | -------------- |
| Module registered  | `[AppDelegate] ✅ BBNativeJSI class found`             | ✅             |
| Module created     | `[BBNativeJSI] ✅ Module instance created`             | ✅             |
| Bridge set         | `[BBNativeJSI] ✅ Bridge stored in _bridge`            | ✅             |
| Module found in JS | `[native.ts] 🔍 BBNativeJSI module: ✅ FOUND`          | ✅             |
| install() called   | `[BBNativeJSI] 🚀 install() called from JavaScript`    | ✅             |
| Bridge available   | `[BBNativeJSI] ✅ Bridge is available`                 | ✅             |
| Runtime available  | `[BBNativeJSI] ✅ Runtime is available!`               | ✅             |
| JSI installed      | `[BBNativeJSI] ✅ Successfully installed JSI bindings` | ✅             |
| install() returned | `[native.ts] 📊 install() returned: true`              | `true`         |
| JSI detected       | `[native.ts] 🎉 JSI fast-path available`               | ✅             |

---

## Next Steps After Reviewing Logs

1. **If all checkpoints pass**: JSI is working! Test proving operations.

2. **If bridge is nil**:
   - Check if app is in Bridgeless mode
   - Verify `setBridge:` is being called
   - Check module registration

3. **If runtime is nil**:
   - Add delay before calling `install()`
   - Check Hermes configuration
   - Verify JavaScript bundle is loaded

4. **If module not found**:
   - Run `pod install` again
   - Check Xcode build logs
   - Verify module is in `Pods-walletmobile` target

5. **If JSI not detected after successful install**:
   - Check for JavaScript errors
   - Verify `installJSIBindings` completed
   - Check if `globalThis` is accessible

---

## Performance Metrics

The logs also include timing information:

```
[native.ts] 📊 install() took: 5 ms
```

Expected timings:

- `install()` call: < 10ms (synchronous)
- JSI detection: < 1ms (immediate check)
- First JSI call: < 1ms (zero-copy)

If timings are significantly higher, investigate:

- Thread contention
- Synchronization issues
- Memory allocation problems
