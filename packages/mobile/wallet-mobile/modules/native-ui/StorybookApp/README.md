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
