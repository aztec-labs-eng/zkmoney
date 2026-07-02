package xyz.obsidion.nativeui.screens.activity

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import xyz.obsidion.nativeui.components.HomeTransaction

/**
 * Compose state holder mirroring the `ActivityViewModel` in
 * ios/Bridge/Activity/NativeActivityExpoView.swift. Props are pushed from
 * React via the Expo Module Prop closures.
 */
class ActivityViewModel {
    var transactions by mutableStateOf<List<HomeTransaction>>(emptyList())
    var activeFilter by mutableStateOf<ActivityFilter?>(null)
}
