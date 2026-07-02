package xyz.obsidion.nativeui.bridge

import android.content.Context
import android.util.Log
import androidx.compose.runtime.Composable
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.viewevent.EventDispatcher
import org.json.JSONArray
import java.util.Date
import xyz.obsidion.nativeui.screens.notifications.AppNotification
import xyz.obsidion.nativeui.screens.notifications.NotificationsView
import xyz.obsidion.nativeui.screens.notifications.NotificationsViewModel

/**
 * Kotlin port of ios/Bridge/Notifications/{NativeNotificationsModule,
 * NativeNotificationsExpoView}.swift.
 */
class NativeNotificationsExpoView(context: Context, appContext: AppContext) :
  ComposeExpoView(context, appContext) {

  val viewModel = NotificationsViewModel()

  private val onBack by EventDispatcher()
  private val onSettings by EventDispatcher()
  private val onMarkAsRead by EventDispatcher()
  private val onNotificationTap by EventDispatcher()

  @Composable
  override fun Content() {
    NotificationsView(
      notifications = viewModel.notifications,
      onBack = { onBack(emptyMap()) },
      onSettings = { onSettings(emptyMap()) },
      onMarkAsRead = { onMarkAsRead(emptyMap()) },
      onNotificationTap = { id -> onNotificationTap(mapOf("id" to id)) },
    )
  }

  companion object {
    /** Mirrors the Swift `NativeNotificationDTO` decode (org.json instead of JSONDecoder). */
    fun decode(json: String?): List<AppNotification> {
      if (json.isNullOrEmpty()) return emptyList()
      return try {
        val array = JSONArray(json)
        (0 until array.length()).map { i ->
          val obj = array.getJSONObject(i)
          AppNotification(
            id = obj.getString("id"),
            title = obj.getString("title"),
            description = obj.getString("description"),
            timestamp = Date(obj.getDouble("timestampMs").toLong()),
            systemIcon = obj.getString("systemIcon"),
            isUnread = obj.optBoolean("isUnread", false),
          )
        }
      } catch (e: Exception) {
        Log.w("NativeNotifications", "Failed to decode notifications: $e")
        emptyList()
      }
    }
  }
}

class NativeNotificationsModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("NativeNotifications")

    View(NativeNotificationsExpoView::class) {
      Events(
        "onBack",
        "onSettings",
        "onMarkAsRead",
        "onNotificationTap",
      )

      Prop("visible") { view: NativeNotificationsExpoView, value: Boolean? ->
        view.viewModel.visible = value ?: false
      }

      Prop("notifications") { view: NativeNotificationsExpoView, json: String? ->
        view.viewModel.notifications = NativeNotificationsExpoView.decode(json)
      }
    }
  }
}
