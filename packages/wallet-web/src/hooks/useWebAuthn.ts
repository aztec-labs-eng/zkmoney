import { useEffect } from "react";
import { getWebAuthnModule } from "src/utils/webAuthnModule";
import { useConfigContext } from "src/contexts";
import { useState } from "react";
import { WebauthnAuthenticator } from "src/backend/kernel/authenticators/WebAuthnAuthenticator";
import { WebAuthnService } from "src/backend/services/WebAuthnService";
import { AccountStorage } from "src/backend/services/AccountStorage";

export const useWebAuthn = (accountStorage: AccountStorage) => {
  const { pxe } = useConfigContext();
  const [webAuthnService, setWebAuthnService] =
    useState<WebAuthnService | null>(null);
  const [webAuthnAuthenticator, setWebAuthnAuthenticator] =
    useState<WebauthnAuthenticator | null>(null);

  // console.log("webAuthnService in useWebAuthn: ", webAuthnService);
  // console.log("webAuthnAuthenticator in useWebAuthn: ", webAuthnAuthenticator);

  useEffect(() => {
    const initiWebAuthnService = async () => {
      if (webAuthnService || !accountStorage || !pxe) return;
      console.log("initializeWebAuthnService...");
      try {
        const webAuthnModule = await getWebAuthnModule(pxe, true);
        if (!webAuthnModule) {
          console.error("webAuthnModule not found");
          return;
        }

        const service = new WebAuthnService(webAuthnModule, accountStorage);
        setWebAuthnService(service);
        console.log("WebAuthnService initialized.");
      } catch (error) {
        console.error("Failed to initialize WebAuthnService:", error);
      }
    };

    initiWebAuthnService();
  }, [accountStorage, webAuthnService, pxe]);

  const createWebAuthn = async () => {
    if (!pxe) {
      console.error("pxe not found");
      return;
    }

    let _webAuthnService;
    if (!webAuthnService) {
      const webAuthnModule = await getWebAuthnModule(pxe, false);
      if (!webAuthnModule) {
        console.error("webAuthnModule not found");
        return;
      }
      _webAuthnService = new WebAuthnService(webAuthnModule, accountStorage);
      setWebAuthnService(_webAuthnService);
    } else {
      _webAuthnService = webAuthnService;
    }

    console.log("createAccountContract...");
    const webAuthnAuthenticator =
      await _webAuthnService.createWebAuthnAuthenticator();

    console.log(
      "webAuthnAuthenticator in createAccount: ",
      webAuthnAuthenticator?.getAddress().toString()
    );

    if (!webAuthnAuthenticator) {
      console.error("Failed to create WebAuthn authenticator");
      return;
    }

    setWebAuthnAuthenticator(webAuthnAuthenticator);
  };

  async function getWebAuthnAuthenticator() {
    if (!webAuthnService) return null;
    return webAuthnService.getWebAuthnAuthenticator();
  }

  return {
    webAuthnService,
    webAuthnAuthenticator,
    createWebAuthn,
    getWebAuthnAuthenticator,
  };
};
