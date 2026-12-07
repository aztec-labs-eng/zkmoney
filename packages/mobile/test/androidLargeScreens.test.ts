import assert from "node:assert/strict"
import { createRequire } from "node:module"
import { test } from "node:test"
import config from "../app.config.ts"

const { ALLOW_RESTRICTED_RESIZABILITY, letterboxLargeScreens } = createRequire(import.meta.url)(
  "../plugins/androidLargeScreens.js",
)

type Element = { $: Record<string, string> }
type Manifest = {
  manifest: { application?: (Element & { property?: Element[]; activity?: Element[] })[] }
}

/** The `AndroidManifest.xml` that Expo 58's template generates for the app, as xml2js parses it. */
function template(): Manifest {
  return {
    manifest: {
      application: [
        {
          $: { "android:name": ".MainApplication", "android:allowBackup": "false" },
          activity: [
            { $: { "android:name": ".MainActivity", "android:screenOrientation": "portrait" } },
          ],
        },
      ],
    },
  }
}

test("the app keeps its portrait lock and asks Android 16 to letterbox it on large screens", () => {
  assert.equal(config.orientation, "portrait")
  assert.ok(config.plugins!.includes("./plugins/withAndroidLargeScreens"))
})

test("the manifest's application sets the opt-out from Android 16's large-screen rules to true", () => {
  const [application] = letterboxLargeScreens(template()).manifest.application!
  assert.equal(
    ALLOW_RESTRICTED_RESIZABILITY,
    "android.window.PROPERTY_COMPAT_ALLOW_RESTRICTED_RESIZABILITY",
  )
  assert.deepEqual(application.property, [
    { $: { "android:name": ALLOW_RESTRICTED_RESIZABILITY, "android:value": "true" } },
  ])
  assert.equal(application.$["android:allowBackup"], "false")
  assert.deepEqual(application.activity, template().manifest.application![0]!.activity)
})

test("a second prebuild leaves one opt-out, set to true, beside the application's other properties", () => {
  const manifest = template()
  const other = {
    $: {
      "android:name": "android.window.PROPERTY_ACTIVITY_EMBEDDING_SPLITS_ENABLED",
      "android:value": "false",
    },
  }
  manifest.manifest.application![0]!.property = [
    other,
    { $: { "android:name": ALLOW_RESTRICTED_RESIZABILITY, "android:value": "false" } },
  ]
  const once = structuredClone(letterboxLargeScreens(manifest))
  assert.deepEqual(once.manifest.application![0]!.property, [
    other,
    { $: { "android:name": ALLOW_RESTRICTED_RESIZABILITY, "android:value": "true" } },
  ])
  assert.deepEqual(letterboxLargeScreens(structuredClone(once)), once)
})

test("a manifest with no application fails the prebuild", () => {
  assert.throws(() => letterboxLargeScreens({ manifest: {} }), /no <application>/)
})
