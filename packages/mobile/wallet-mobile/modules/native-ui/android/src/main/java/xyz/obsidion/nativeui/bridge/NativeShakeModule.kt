package xyz.obsidion.nativeui.bridge

import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlin.math.sqrt

/**
 * Android counterpart of ios/Bridge/Shared/NativeShakeModule.swift. iOS relies
 * on ShakeDetectingWindow posting a notification; on Android the module can
 * detect shakes itself from the accelerometer, emitting the same `onShake`
 * event whenever the g-force spikes above a shake threshold.
 */
class NativeShakeModule : Module(), SensorEventListener {
  private var sensorManager: SensorManager? = null
  private var lastShakeAt = 0L

  override fun definition() = ModuleDefinition {
    Name("ObsidionShake")

    Events("onShake")

    OnStartObserving {
      val manager =
        appContext.reactContext?.getSystemService(Context.SENSOR_SERVICE) as? SensorManager
      val accelerometer = manager?.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
      if (manager != null && accelerometer != null) {
        manager.registerListener(this@NativeShakeModule, accelerometer, SensorManager.SENSOR_DELAY_UI)
        sensorManager = manager
      }
    }

    OnStopObserving {
      sensorManager?.unregisterListener(this@NativeShakeModule)
      sensorManager = null
    }
  }

  override fun onSensorChanged(event: SensorEvent) {
    val gX = event.values[0] / SensorManager.GRAVITY_EARTH
    val gY = event.values[1] / SensorManager.GRAVITY_EARTH
    val gZ = event.values[2] / SensorManager.GRAVITY_EARTH
    val gForce = sqrt(gX * gX + gY * gY + gZ * gZ)

    // ~2.7g matches the feel of the iOS UIKit shake gesture; debounce so one
    // physical shake produces one event.
    if (gForce > 2.7f) {
      val now = System.currentTimeMillis()
      if (now - lastShakeAt > 1000L) {
        lastShakeAt = now
        sendEvent("onShake")
      }
    }
  }

  override fun onAccuracyChanged(sensor: Sensor?, accuracy: Int) = Unit
}
