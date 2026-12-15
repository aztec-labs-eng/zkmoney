# Screen-off proving on Android

This experiment asks whether a partial wake lock could keep a proof running when the person turns the screen off, in place of the short foreground service that the wallet starts today ([leaving the app](../../internal-docs/mobile/android.md#leaving-the-app)).

## The probe

The probe is a small app with no wallet code. A run puts a CPU load on every core, which stands in for a proof, and logs a line every 5 seconds. It runs in one of four modes:

| Mode | What keeps the load running |
| --- | --- |
| `none` | Nothing. |
| `lock` | A partial wake lock, held from the start of the run. |
| `service` | A `shortService` foreground service, started 700 ms after the app's activity stops, as the wallet's `WorkService` is. This is the wallet today. |
| `both` | The wake lock and the service. |

Each log line gives these values:

- `slept`: how long the phone slept during the 5 seconds. `uptimeMillis` stops while the phone sleeps, and `elapsedRealtime` does not.
- `late`: how late the tick ran with the phone awake. A frozen process wakes late.
- `rate`: how fast the load ran while the phone was awake.
- `importance`: 100 in front, 125 with a foreground service, 325 in front with the screen off, 400 cached.
- `cpuset`: the cores Android lets the process use, such as `/top-app` or `/background`.

The summary at the end of a run counts the time the app was away. `awayWork` compares the work done away with the work the load would do in front in the same time.

## Run it

Build the APK with the JDK that ships with Android Studio:

```bash
JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home" ANDROID_HOME=~/Library/Android/sdk ./gradlew assembleDebug
```

Connect the phone with adb and unlock it. Then run every mode:

```bash
PATH="$HOME/Library/Android/sdk/platform-tools:$PATH" ./run.sh
```

For each mode, `run.sh` keeps the app in front for 20 seconds, presses the power button, waits `OFF_SECONDS` (300 by default), wakes the phone, and stops the run. `LEAVE=home` presses Home in place of the power button. `MODES` picks the modes. The script tells Android that the cable is out for the length of the runs, because a charging phone never dozes. The full log goes to `out/probe.log`.

The cable can keep some phones from sleeping. When the `none` run shows `slept=0s`, the run is not valid. In that case, run each mode by hand with the cable out: tap the mode, press the power button, wait 5 minutes, wake the phone, and tap `stop`. Then read the log with `adb shell run-as money.zk.screenoff cat files/probe.log`.

## Results

On 2026-12-15 a Pixel 9a (Android 16) ran every mode on its cable, with the screen off for 3 minutes each (`OFF_SECONDS=180`):

| Mode | Importance with the screen off | cpuset | Work away, of the pace in front | Slept |
|---|---|---|---|---|
| `none` | 325 | `/background` | 20% | 0 s |
| `lock` | 325 | `/background` | 19% | 0 s |
| `service` | 125 | `/foreground` | 92% | 0 s |
| `both` | 125 | `/foreground` | 91% | 0 s |

- The cable kept the phone awake in every mode, `none` included, so this run does not show sleep.
- With the screen off, Android moves an app without a foreground service to the background cpuset, which runs only on the small cores. The work ran at a fifth of its pace in front. The short service kept the app in the foreground cpuset, at nearly its full pace.
- The service started at the moment the screen went off, in `service` and `both`. Turning the screen off counts as leaving the app.

Off the cable on the same day, the phone slept 2.5 seconds after its screen went off, once nothing held a wake lock. A wallet payment with the wake lock (#5460) proved in 19.5 seconds while the screen went off twice, and the lock was held through all of it.
