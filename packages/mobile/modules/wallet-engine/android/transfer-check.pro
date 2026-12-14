# TEST ONLY: JNA reads these by reflection and by name.
-keep class com.sun.jna.** { *; }
-keep class * implements com.sun.jna.** { *; }
-keep class uniffi.transfer_check.** { *; }
-dontwarn java.awt.**
