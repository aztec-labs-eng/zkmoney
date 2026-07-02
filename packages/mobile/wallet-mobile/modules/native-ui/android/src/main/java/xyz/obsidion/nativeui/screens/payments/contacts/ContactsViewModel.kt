package xyz.obsidion.nativeui.screens.payments.contacts

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import xyz.obsidion.nativeui.models.ContactOption

/**
 * Compose state holder mirroring ios/Screens/Payments/Contacts/ContactsViewModel.swift.
 * Props are pushed from React via the Expo Module Prop closures.
 */
class ContactsViewModel {
    var visible by mutableStateOf(false)
    var contacts by mutableStateOf<List<ContactOption>>(emptyList())
}
