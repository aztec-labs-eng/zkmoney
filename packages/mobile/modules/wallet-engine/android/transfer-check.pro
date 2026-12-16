# JNA reads these by reflection and by name for UniFFI Kotlin bindings.
-keep class com.sun.jna.** { *; }
-keep class * implements com.sun.jna.** { *; }
-keep class uniffi.transfer_check.** { *; }
# JNA's desktop AWT helpers name java.awt classes, which Android lacks. Nothing on Android calls them.
-dontwarn java.awt.**
