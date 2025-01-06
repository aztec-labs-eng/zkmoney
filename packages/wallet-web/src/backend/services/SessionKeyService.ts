import { AccountStorage } from "./AccountStorage"
import { SessionKeyModuleContract } from "../contracts"
import { SessionKeyAuthenticator } from "../kernel"
import { poseidon2Hash } from "@aztec/foundation/crypto"
import { Fq, Fr } from "@aztec/foundation/fields"
import { AztecAddress } from "@aztec/foundation/aztec-address"
import { CompleteAddress } from "@aztec/aztec.js"

export interface SessionKeyInfo {
  targetContract: string
  schnorrPrivateKey: string
  selector: string
}

export class SessionKeyService {
  private sessionKeyAuthenticatorContract: SessionKeyModuleContract
  // private accountStorage: AccountStorage
  // private cccountAztecAddressStr: string

  // nested map of accountId -> sessionId -> schnorrPrivateKey Info
  private sessionKeyInfo: Map<string, Map<string, SessionKeyInfo>>

  constructor(
    sessionKeyAuthenticatorContract: SessionKeyModuleContract,
    // accountStorage: AccountStorage,
    private currentAccountAztecAddressStr: string,
  ) {
    this.sessionKeyAuthenticatorContract = sessionKeyAuthenticatorContract
    // this.accountStorage = accountStorage
    this.sessionKeyInfo = new Map()

    this.loadSessionKeyInfo()
  }

  private parseJSON<T>(json: string): T {
    return JSON.parse(json) as T
  }

  private loadSessionKeyInfo() {
    const sessionKeyInfo = localStorage.getItem(
      "obsidion_session_key_" + this.currentAccountAztecAddressStr,
    )
    if (sessionKeyInfo) {
      const parsed = this.parseJSON<Record<string, Record<string, SessionKeyInfo>>>(sessionKeyInfo)
      this.sessionKeyInfo = new Map(
        Object.entries(parsed).map(([accountId, sessionMap]) => [
          accountId,
          new Map(Object.entries(sessionMap)),
        ]),
      )
    }
  }

  private saveSessionKeyInfo() {
    const obj: { [key: string]: { [key: string]: SessionKeyInfo } } = {}
    this.sessionKeyInfo.forEach((sessionMap, accountId) => {
      obj[accountId] = {}
      sessionMap.forEach((info, sessionId) => {
        obj[accountId][sessionId] = info
      })
    })
    localStorage.setItem(
      "obsidion_session_key_" + this.currentAccountAztecAddressStr,
      JSON.stringify(obj),
    )
  }

  public getSessionKeyInfo(sessionId: string): SessionKeyInfo | undefined {
    console.log("getSessionKeyInfo...: ")
    console.log("sessionId: ", sessionId)
    console.log("this.currentAccountAztecAddressStr: ", this.currentAccountAztecAddressStr)

    return this.sessionKeyInfo.get(this.currentAccountAztecAddressStr)?.get(sessionId)
  }

  public async getSessionKeyAuthenticator(
    sessionId: string,
  ): Promise<SessionKeyAuthenticator | undefined> {
    console.log("getSessionKeyAuthenticator...: ")

    console.log("sessionId: ", sessionId)

    const sessionKeyInfo = this.getSessionKeyInfo(sessionId)
    console.log("sessionKeyInfo: ", sessionKeyInfo)
    if (!sessionKeyInfo) {
      // can also call contract to get session key info actually
      throw new Error("No session key info found for current account")
    }

    console.log("sessionKeyInfo.targetContract: ", sessionKeyInfo.targetContract)
    console.log("sessionKeyInfo.schnorrPrivateKey: ", sessionKeyInfo.schnorrPrivateKey)
    console.log("sessionKeyInfo.selector: ", sessionKeyInfo.selector)

    return new SessionKeyAuthenticator(this.sessionKeyAuthenticatorContract.address, {
      target: AztecAddress.fromString(sessionKeyInfo.targetContract),
      key: Fq.fromString(sessionKeyInfo.schnorrPrivateKey),
      selector: Fr.fromString(sessionKeyInfo.selector),
    })
  }

  setSessionKeyInfo(sessionKeyInfo: SessionKeyInfo): string | undefined {
    const sessionId = this.getSessionId(
      sessionKeyInfo.targetContract,
      sessionKeyInfo.selector,
      this.currentAccountAztecAddressStr,
    )

    let sessionIdToInfo = this.sessionKeyInfo.get(this.currentAccountAztecAddressStr)
    if (!sessionIdToInfo) {
      sessionIdToInfo = new Map().set(sessionId.toString(), {
        targetContract: sessionKeyInfo.targetContract,
        schnorrPrivateKey: sessionKeyInfo.schnorrPrivateKey,
        selector: sessionKeyInfo.selector,
      })
    } else {
      sessionIdToInfo.set(sessionId.toString(), {
        targetContract: sessionKeyInfo.targetContract,
        schnorrPrivateKey: sessionKeyInfo.schnorrPrivateKey,
        selector: sessionKeyInfo.selector,
      })
    }
    this.sessionKeyInfo.set(this.currentAccountAztecAddressStr, sessionIdToInfo)
    this.saveSessionKeyInfo()

    return sessionId.toString()
  }

  setSessionKeyInfos(sessionKeyInfos: SessionKeyInfo[]): string[] {
    const sessionIds: string[] = []
    for (const sessionKeyInfo of sessionKeyInfos) {
      const sessionId = this.setSessionKeyInfo(sessionKeyInfo)
      if (sessionId) {
        sessionIds.push(sessionId)
      }
    }
    return sessionIds
  }

  getSessionId(targetContract: string, selector: string, address: string): string {
    return poseidon2Hash([
      Fr.fromString(targetContract),
      Fr.fromString(selector),
      Fr.fromString(address),
    ]).toString()
  }
}
