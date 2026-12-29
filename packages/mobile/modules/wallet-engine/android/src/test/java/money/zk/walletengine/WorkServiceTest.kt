package money.zk.walletengine

import android.Manifest
import android.app.Notification
import android.app.NotificationManager
import android.content.ComponentName
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Looper
import java.time.Duration
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowPowerManager
import org.robolectric.shadows.ShadowSystemClock

/**
 * Android lifecycle, wake lock, and manifest checks for [WorkService]
 * (internal-docs/mobile/android.md, "Leaving the app").
 */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34])
class WorkServiceTest {
  private companion object {
    const val LIMIT_MS = 3 * 60 * 1000L
  }

  @After
  fun tearDown() {
    WorkService.stop()
    WorkService.describe(RuntimeEnvironment.getApplication(), null)
    WorkService.name(null)
    WorkService.timedOut = {}
    ShadowPowerManager.reset()
  }

  @Test
  fun `holds the work wake lock while running and releases it on stop`() {
    val app = RuntimeEnvironment.getApplication()
    assertTrue(WorkService.start(app))

    val controller = Robolectric.buildService(WorkService::class.java).create().startCommand(0, 1)
    val service = controller.get()
    val wakeLock = ShadowPowerManager.getLatestWakeLock()
    assertNotNull(wakeLock)
    val shadowLock = shadowOf(wakeLock)

    assertTrue(wakeLock!!.isHeld)
    assertEquals("zkmoney:work", shadowLock.tag)
    assertFalse(shadowLock.isReferenceCounted)
    assertNotNull(shadowOf(service).lastForegroundNotification)
    assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE, service.foregroundServiceType)

    WorkService.stop()
    assertTrue(shadowOf(service).isStoppedBySelf)
    controller.destroy()
    assertFalse(wakeLock.isHeld)
  }

  @Test
  fun `wake lock expires at the 3-minute backstop and destroy after expiry succeeds`() {
    val controller = Robolectric.buildService(WorkService::class.java).create()
    val wakeLock = ShadowPowerManager.getLatestWakeLock()
    assertNotNull(wakeLock)

    ShadowSystemClock.advanceBy(Duration.ofMillis(LIMIT_MS - 1))
    assertTrue(wakeLock!!.isHeld)

    ShadowSystemClock.advanceBy(Duration.ofMillis(2))
    assertFalse(wakeLock.isHeld)

    // Non-reference-counted release after timeout must not throw WakeLock under-locked.
    controller.destroy()
    assertFalse(wakeLock.isHeld)
  }

  @Test
  fun `stopping before onStartCommand stops the service and releases the wake lock`() {
    val app = RuntimeEnvironment.getApplication()
    assertTrue(WorkService.start(app))
    WorkService.stop()

    val controller = Robolectric.buildService(WorkService::class.java).create().startCommand(0, 1)
    val service = controller.get()
    val wakeLock = ShadowPowerManager.getLatestWakeLock()
    assertNotNull(wakeLock)

    assertNotNull(shadowOf(service).lastForegroundNotification)
    assertTrue(shadowOf(service).isStoppedBySelf)
    assertTrue(wakeLock!!.isHeld)

    controller.destroy()
    assertFalse(wakeLock.isHeld)
  }

  @Test
  fun `Android 14+ onTimeout notifies timedOut once, stops the service, and destroy releases the wake lock`() {
    val app = RuntimeEnvironment.getApplication()
    var timeouts = 0
    WorkService.timedOut = { timeouts++ }
    assertTrue(WorkService.start(app))

    val controller = Robolectric.buildService(WorkService::class.java).create().startCommand(0, 1)
    val service = controller.get()
    val wakeLock = ShadowPowerManager.getLatestWakeLock()
    assertNotNull(wakeLock)
    assertTrue(wakeLock!!.isHeld)

    service.onTimeout(1)
    service.onTimeout(1, ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE)
    assertEquals(1, timeouts)
    assertTrue(shadowOf(service).isStoppedBySelf)

    controller.destroy()
    assertFalse(wakeLock.isHeld)
  }

  @Test
  @Config(sdk = [33])
  fun `before Android 14 the service times out after 3 minutes and releases the wake lock`() {
    val app = RuntimeEnvironment.getApplication()
    var timeouts = 0
    WorkService.timedOut = { timeouts++ }
    assertTrue(WorkService.start(app))

    val controller = Robolectric.buildService(WorkService::class.java).create().startCommand(0, 1)
    val service = controller.get()
    val wakeLock = ShadowPowerManager.getLatestWakeLock()
    assertNotNull(wakeLock)
    assertTrue(wakeLock!!.isHeld)

    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(LIMIT_MS - 1))
    assertEquals(0, timeouts)
    assertFalse(shadowOf(service).isStoppedBySelf)
    assertTrue(wakeLock.isHeld)

    shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(1))
    assertEquals(1, timeouts)
    assertTrue(shadowOf(service).isStoppedBySelf)

    controller.destroy()
    assertFalse(wakeLock.isHeld)
  }

  @Test
  fun `work that is no payment has its title until a payment's words replace it`() {
    val app = RuntimeEnvironment.getApplication()
    val notifications = shadowOf(app.getSystemService(NotificationManager::class.java))
    WorkService.name("Creating your deposit address")
    assertTrue(WorkService.start(app))
    val service = Robolectric.buildService(WorkService::class.java).create().startCommand(0, 1).get()
    assertEquals("Creating your deposit address", titleOf(shadowOf(service).lastForegroundNotification))

    WorkService.describe(app, WorkWords())
    assertEquals("", titleOf(notifications.getNotification(1)))
    WorkService.name(null)
    assertEquals("", titleOf(notifications.getNotification(1)))
    WorkService.name("Creating your deposit address")
    WorkService.describe(app, null)
    assertEquals("Creating your deposit address", titleOf(notifications.getNotification(1)))

    WorkService.describe(app, WorkWords())
    WorkService.ended(app, WorkWords(), sent = true, away = true)
    assertEquals("Creating your deposit address", titleOf(notifications.getNotification(1)))

    WorkService.name(null)
    assertNull(titleOf(notifications.getNotification(1)))
  }

  private fun titleOf(notification: Notification) =
    notification.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()

  @Test
  fun `manifest declares WAKE_LOCK and registers WorkService as a non-exported shortService`() {
    val app = RuntimeEnvironment.getApplication()
    val permissions = app.packageManager
      .getPackageInfo(app.packageName, PackageManager.GET_PERMISSIONS)
      .requestedPermissions
      ?.toSet()
      .orEmpty()
    assertTrue(Manifest.permission.WAKE_LOCK in permissions)
    assertTrue(Manifest.permission.FOREGROUND_SERVICE in permissions)

    val serviceInfo = app.packageManager.getServiceInfo(ComponentName(app, WorkService::class.java), 0)
    assertFalse(serviceInfo.exported)
    assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_SHORT_SERVICE, serviceInfo.foregroundServiceType)
  }
}
