# StorybookApp

StorybookKit catalogue for the NativeUIKit design-system package. The root view is
`StorybookKit.Storybook()`, which discovers every `#Preview` compiled into the
linked NativeUIKit library at runtime: the same component implementations the
production app ships via the NativeUI pod.

```sh
ruby generate.rb            # regenerate StorybookApp.xcodeproj (idempotent)
open StorybookApp.xcodeproj # run the StorybookApp scheme on an iOS 17+ simulator
```

Notes:
- First build prompts to trust swift-storybook's macro (CLI: `-skipMacroValidation`).
- swift-storybook is pinned to 2.9.1 (3.0.0 needs swift-tools 6.3, newer than Xcode 26.0's Swift 6.2).
- The target links `-all_load` so the statically linked NativeUIKit's preview
  registrations survive dead-stripping (see the swift-storybook README). Catalogue-only.
- Deployment target 17.0 (the `Storybook` view is iOS 17+); NativeUIKit itself stays 15.1.
- `StorybookAppUITests` smoke-checks discovery and opens a component page on-simulator:
  `xcodebuild -project StorybookApp.xcodeproj -scheme StorybookApp -destination 'platform=iOS Simulator,name=iPhone 17 Pro' -skipMacroValidation test`

## CI screenshots

`UITests/ScreenshotCatalogueTests.swift` walks the catalogue's search UI and screenshots every
`#Preview` of the key screen files listed in the test (each `ios/Screens/` top-level
ContentView/sheet). It only runs with `SCREENSHOT_CATALOGUE=1` in the runner environment
(`TEST_RUNNER_SCREENSHOT_CATALOGUE=1` on the xcodebuild invocation), so plain `xcodebuild test`
stays the quick smoke. Renaming or removing a listed screen file fails the walk — update the
manifest in the same change.

`.github/workflows/ci-mobile-screenshots.yml` runs the walk on `native-ui/**` PRs, exports the
attachments via `xcrun xcresulttool export attachments`, and `scripts/build-gallery.mjs` turns them
into a markdown gallery. The gallery is uploaded as a run artifact and pushed to the orphan
`screenshots` branch under `<branch-with-slashes-dashed>/index.md` (latest run per branch only), so
it renders in GitHub's blob view with normal repo auth. PRs get a sticky comment linking to it.
