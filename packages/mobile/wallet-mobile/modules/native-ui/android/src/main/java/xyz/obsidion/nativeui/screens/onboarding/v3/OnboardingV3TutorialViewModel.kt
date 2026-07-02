package xyz.obsidion.nativeui.screens.onboarding.v3

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue

/**
 * Kotlin port of
 * ios/Screens/OnboardingV3/Tutorial/OnboardingV3TutorialViewModel.swift.
 *
 * Slide copy is static, but React pushes the freshly-claimed `usertag` so the
 * first slide can name the user's public address ("Anyone can send to
 * @<tag>.zk.money…").
 */
class OnboardingV3TutorialViewModel {
    var usertag by mutableStateOf("")
}
