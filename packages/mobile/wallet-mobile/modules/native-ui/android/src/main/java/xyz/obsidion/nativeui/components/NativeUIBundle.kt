package xyz.obsidion.nativeui.components

/**
 * N/A on Android — ios/Components/NativeUIBundle.swift resolves the resource
 * `Bundle` that hosts the module's image assets (`NativeUI.bundle`). Android
 * loads assets through generated resource ids (`R.drawable.*`,
 * `painterResource`), so there is no bundle-lookup equivalent to port.
 *
 * Asset-name mapping (iOS imageset → Android drawable):
 *   error-state-shield  → R.drawable.error_state_shield
 *   privacy-shield-eye  → R.drawable.privacy_shield_eye
 *   usdc-logo           → R.drawable.usdc_logo
 * SVG-only imagesets (icon-wallet-line, action-*) have no PNG to copy; see
 * [drawableIdForAssetName] for the runtime-name fallback used by components
 * that receive asset names as props.
 */
object NativeUIBundle {
    /**
     * Resolves an iOS-style asset name ("action-send") to an Android drawable
     * id at runtime, sanitising to snake_case ("action_send"). Returns 0 when
     * no matching drawable is bundled.
     */
    fun drawableIdForAssetName(context: android.content.Context, name: String): Int {
        val sanitized = name.lowercase()
            .replace(Regex("[^a-z0-9]"), "_")
            .trimStart('_')
            .let { if (it.firstOrNull()?.isDigit() == true) "img_$it" else it }
        return context.resources.getIdentifier(sanitized, "drawable", context.packageName)
    }
}
