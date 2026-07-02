package xyz.obsidion.nativeui.screens.onboarding

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Compose state holder mirroring
 * ios/Screens/Onboarding/Onboarding/OnboardingViewModel.swift.
 * Props are pushed from React via the Expo Module Prop closures.
 */
class OnboardingViewModel {
    var step by mutableStateOf("splash")
    var isCreating by mutableStateOf(false)
    var creationStatus by mutableStateOf("")
    var creationError by mutableStateOf("")
    var tagInput by mutableStateOf("")
    var tagError by mutableStateOf("")
    var isRegistering by mutableStateOf(false)
}
