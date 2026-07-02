package xyz.obsidion.nativeui.screens.notifications

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import java.util.Date

/**
 * Kotlin port of the `AppNotification` model defined in
 * ios/Screens/Notifications/NotificationsView.swift.
 */
data class AppNotification(
    val id: String,
    val title: String,
    val description: String,
    val timestamp: Date,
    /** SF-symbol name pushed from React; rendered via the SFSymbol shim. */
    val systemIcon: String,
    val isUnread: Boolean = false,
)

/**
 * Compose state holder mirroring the `NotificationsViewModel: ObservableObject`
 * in ios/Bridge/Notifications/NativeNotificationsExpoView.swift. Props are
 * pushed from React via the Expo Module Prop closures.
 */
class NotificationsViewModel {
    // Kept for prop parity with iOS; visibility is driven by the React layer.
    var visible by mutableStateOf(false)
    var notifications by mutableStateOf<List<AppNotification>>(emptyList())
}
