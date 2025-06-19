import * as fs from "fs"
import * as path from "path"

// Simple data store for testing recovery service

type RecoveryMethod = "zkEmail" | "zkPassport" | "zkJWT"

type MasterKeyRecord = {
  masterKey: string // The actual master key for the account
  recoveryMethod: RecoveryMethod // Which recovery method this is for
  salt: number | string // The salt used to derive the account address
  addedAt: number // When this recovery method was added
  hasBeenRecovered: boolean // Has this account been recovered using this method
  isRevoked: boolean // Has the user revoked this recovery method
}

class MasterKeyStore {
  // Hardcoded TEE ID for testing
  private static readonly TEE_ID =
    BigInt(0x02d85e78ce1f687e3a304cd13122f6a9585a835ee8f4bd524d1e2d9e9ecc068f)

  // Simple in-memory storage: Map<accountId, Map<recoveryMethod, MasterKeyRecord>>
  private static accountRecords: Map<string, Map<RecoveryMethod, MasterKeyRecord>> = new Map()

  // Reverse lookup: Map<recoveryIdentifier, accountId>
  // recoveryIdentifier examples: "email:user@example.com", "passport:John|Doe|1990-01-01"
  private static recoveryToAccount: Map<string, string> = new Map()

  static addMasterKey(
    accountId: string,
    masterKey: string,
    recoveryMethod: RecoveryMethod,
    recoveryIdentifier: string, // e.g., "user@example.com" or "John|Doe|1990-01-01"
    salt: number | string = 1, // Default to current constant salt
  ) {
    if (!this.accountRecords.has(accountId)) {
      this.accountRecords.set(accountId, new Map())
    }

    const accountMethods = this.accountRecords.get(accountId)!

    accountMethods.set(recoveryMethod, {
      masterKey,
      recoveryMethod,
      salt,
      addedAt: Date.now(),
      hasBeenRecovered: false,
      isRevoked: false,
    })

    // Add reverse lookup mapping
    const lookupKey = `${recoveryMethod}:${recoveryIdentifier}`
    this.recoveryToAccount.set(lookupKey, accountId)

    console.log(`Added ${recoveryMethod} recovery for account ${accountId}`)
  }

  static getMasterKey(
    accountId: string,
    recoveryMethod: RecoveryMethod,
  ): MasterKeyRecord | undefined {
    const accountMethods = this.accountRecords.get(accountId)
    if (!accountMethods) return undefined

    const record = accountMethods.get(recoveryMethod)
    if (!record || record.isRevoked) return undefined

    return record
  }

  static markAsRecovered(accountId: string, recoveryMethod: RecoveryMethod): boolean {
    const record = this.getMasterKey(accountId, recoveryMethod)
    if (!record) return false

    record.hasBeenRecovered = true
    console.log(`Marked ${recoveryMethod} recovery as used for account ${accountId}`)
    return true
  }

  static revokeRecoveryMethod(accountId: string, recoveryMethod: RecoveryMethod): boolean {
    const accountMethods = this.accountRecords.get(accountId)
    if (!accountMethods) return false

    const record = accountMethods.get(recoveryMethod)
    if (!record) return false

    record.isRevoked = true
    console.log(`Revoked ${recoveryMethod} recovery for account ${accountId}`)
    return true
  }

  static getAccountRecoveryMethods(accountId: string): MasterKeyRecord[] {
    const accountMethods = this.accountRecords.get(accountId)
    if (!accountMethods) return []

    return Array.from(accountMethods.values()).filter((record) => !record.isRevoked)
  }

  static hasAccount(accountId: string): boolean {
    return this.accountRecords.has(accountId)
  }

  static getTeeId(): string {
    return this.TEE_ID.toString()
  }

  // Recovery methods - user proves identity to get their master key back
  static recoverMasterKeyByEmail(email: string): MasterKeyRecord | undefined {
    const lookupKey = `zkEmail:${email.toLowerCase()}`
    const accountId = this.recoveryToAccount.get(lookupKey)
    if (!accountId) return undefined

    return this.getMasterKey(accountId, "zkEmail")
  }

  static recoverMasterKeyByPassport(
    firstName: string,
    lastName: string,
    dob: string,
  ): MasterKeyRecord | undefined {
    const passportData = `${firstName}|${lastName}|${dob}`
    const lookupKey = `zkPassport:${passportData}`
    const accountId = this.recoveryToAccount.get(lookupKey)
    if (!accountId) return undefined

    return this.getMasterKey(accountId, "zkPassport")
  }

  static recoverMasterKeyByJWT(emailHash: string): MasterKeyRecord | undefined {
    const lookupKey = `zkJWT:${emailHash}`
    const accountId = this.recoveryToAccount.get(lookupKey)
    if (!accountId) return undefined

    return this.getMasterKey(accountId, "zkJWT")
  }

  // For testing - clear all data
  static clearAll() {
    this.accountRecords.clear()
    this.recoveryToAccount.clear()
    console.log("Cleared all recovery data")
  }

  // For testing - get all accounts
  static getAllAccounts(): string[] {
    return Array.from(this.accountRecords.keys())
  }

  // For debugging - get all recovery mappings
  static getAllRecoveryMappings(): Record<string, string> {
    return Object.fromEntries(this.recoveryToAccount)
  }
}

export default MasterKeyStore
