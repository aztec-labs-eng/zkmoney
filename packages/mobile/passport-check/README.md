# Passport test (MOB-283, throwaway)

One check of a real passport with ZKPassport's SDK on an Android phone, outside the wallet. Never merged.

The app shows whether the check passed, the step it stopped at, the time of each step and the peak memory. It keeps nothing from the passport:

- **Logs.** `quiet.cpp` drops every log line of the process, Java and native, before any other code runs. A crash ends the process without Android's crash report.
- **Screens.** No screenshot, screen recording or recent-apps picture, and no keyboard, on our screen and on the SDK's.
- **Network.** `FilesOnlyHttp` lets the SDK download public files and read the registry on Aztec testnet, and refuses the rest, ZKPassport's cloud prover included.
- **Disk.** `KeepingProver` refuses a circuit that would put the prover's memory on disk. `Leftovers` deletes everything in the cache but the two public files.

```shell
./gradlew assembleRealRelease        # the build for the phone
./gradlew assembleRehearsalRelease   # with ZKPassport's made-up passport, for the emulator
./gradlew assembleRehearsalRelease -Ploud -PshowScreens   # logs and screenshots on, as a control
```
