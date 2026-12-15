# JNA reads these by reflection and by name for UniFFI Kotlin bindings.
-keep class com.sun.jna.** { *; }
-keep class * implements com.sun.jna.** { *; }
-keep class uniffi.transfer_check.** { *; }
