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

    // this.loadSessionKeyInfo()
    // this.initialize()
  }

  public async initialize() {
    console.log("initialize in SessionKeyService...")
    await this.loadSessionKeyInfo()
  }

  private async loadSessionKeyInfo() {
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

  private parseJSON<T>(json: string): T {
    return JSON.parse(json) as T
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

  public async getSessionKeyInfo(sessionId: string): Promise<SessionKeyInfo | undefined> {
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

    const sessionKeyInfo = await this.getSessionKeyInfo(sessionId)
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

  async setSessionKeyInfo(sessionKeyInfo: SessionKeyInfo): Promise<string | undefined> {
    const sessionId = await this.getSessionId(
      sessionKeyInfo.targetContract,
      sessionKeyInfo.selector,
      this.currentAccountAztecAddressStr,
    )
    console.log("sessionId: ", sessionId)
    let sessionIdToInfo = this.sessionKeyInfo.get(this.currentAccountAztecAddressStr)
    console.log("sessionIdToInfo: ", sessionIdToInfo)
    if (!sessionIdToInfo) {
      console.log("sessionIdToInfo is null")
      sessionIdToInfo = new Map().set(sessionId.toString(), {
        targetContract: sessionKeyInfo.targetContract,
        schnorrPrivateKey: sessionKeyInfo.schnorrPrivateKey,
        selector: sessionKeyInfo.selector,
      })
      console.log("sessionIdToInfo: ", sessionIdToInfo)
    } else {
      console.log("sessionIdToInfo is not null")
      sessionIdToInfo.set(sessionId.toString(), {
        targetContract: sessionKeyInfo.targetContract,
        schnorrPrivateKey: sessionKeyInfo.schnorrPrivateKey,
        selector: sessionKeyInfo.selector,
      })
      console.log("sessionIdToInfo: ", sessionIdToInfo)
    }
    this.sessionKeyInfo.set(this.currentAccountAztecAddressStr, sessionIdToInfo)
    this.saveSessionKeyInfo()

    return sessionId.toString()
  }

  async setSessionKeyInfos(sessionKeyInfos: SessionKeyInfo[]): Promise<string[]> {
    const sessionIds: string[] = []
    for (const sessionKeyInfo of sessionKeyInfos) {
      const sessionId = await this.setSessionKeyInfo(sessionKeyInfo)
      if (sessionId) {
        sessionIds.push(sessionId)
      }
    }
    return sessionIds
  }

  async getSessionId(targetContract: string, selector: string, address: string): Promise<string> {
    return poseidon2Hash([
      Fr.fromString(targetContract),
      Fr.fromString(selector),
      Fr.fromString(address),
    ]).toString()
  }
}
