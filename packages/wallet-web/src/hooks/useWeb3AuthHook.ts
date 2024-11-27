import { useState } from "react";
import { useWeb3Auth } from "@web3auth/modal-react-hooks";
import { deriveMasterSecretKeyFromEntropy, ENC_KEY_TYPE } from "src/backend";
import { useEffect } from "react";

export const useWeb3AuthHook = (
  isAccountSet: boolean,
  encKeyType: ENC_KEY_TYPE | null,
  accountExists: boolean
) => {
  const isEncKeyWeb3Auth = encKeyType === ENC_KEY_TYPE.WEB3AUTH;
  const { web3Auth, provider, connect } = useWeb3Auth();
  const [isWeb3AuthReady, setIsWeb3AuthReady] = useState(false);

  useEffect(() => {
    const initWeb3Auth = async () => {
      if (
        isAccountSet ||
        (!isWeb3AuthReady && !isEncKeyWeb3Auth) ||
        !accountExists
      )
        return;
      console.log("initWeb3Auth...");

      if (web3Auth && provider) {
        console.log("web3Auth initialized");
        setIsWeb3AuthReady(true);
      } else if (web3Auth && !provider) {
        console.log("connect...");
        await connect();
      } else {
        console.log("web3Auth not initialized");
      }
    };

    // Initial call to initWeb3Auth
    initWeb3Auth();

    // Set up interval to call initWeb3Auth every 3 seconds (3000 milliseconds)
    const intervalId = setInterval(() => {
      initWeb3Auth();
    }, 3000);
    return () => clearInterval(intervalId);
  }, [isEncKeyWeb3Auth, web3Auth, provider, isAccountSet]);

  const getWeb3AuthSecretKey = async (index: number) => {
    console.log("3");
    if (!isEncKeyWeb3Auth) return;

    console.log("getWeb3AuthSecretKey...");
    console.log("web3Auth in getWeb3AuthSecretKey: ", web3Auth);
    console.log("provider in getWeb3AuthSecretKey: ", provider);

    if (!web3Auth) throw new Error("Web3Auth not initialized");

    let _provider = provider ?? (await connect());

    console.log("provider in getWeb3AuthSecretKey: ", _provider);

    if (!_provider) throw new Error("Provider not found");

    const privateKey = await _provider.request({
      method: "private_key",
    });

    console.log("entropy from web3auth: ", privateKey);

    if (!privateKey) throw new Error("Failed to fetch Web3Auth PrivateKey");

    return deriveMasterSecretKeyFromEntropy(privateKey as string, index);
  };

  return {
    isWeb3AuthReady,
    getWeb3AuthSecretKey,
  };
};
