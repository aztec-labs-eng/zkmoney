import { useEffect, useRef, useState } from "react";
import {
  AccountStorage,
  RpcQueueRequest,
  rpcError,
  rpcResult,
  RpcService,
  ExtraParams,
} from "src/backend";
import { ConnectWallet, ConfirmTx } from "src/components";
import { usePXE } from "src/hooks";

interface WalletPopupProps {
  isDarkTheme: boolean;
}

type ActiveComponent = "ConnectWallet" | "ConfirmTx" | null;

export function WalletPopup(props: WalletPopupProps) {
  const { pxe } = usePXE();
  const [rpcService, setRpcService] = useState<RpcService | null>(null);
  const [activeComponent, setActiveComponent] = useState<ActiveComponent>(null);
  const [currentRequest, setCurrentRequest] = useState<RpcQueueRequest | null>(
    null
  );

  const accountStorageRef = useRef<AccountStorage>(new AccountStorage());
  const accountStorage = accountStorageRef.current;

  console.log("currentRequest", currentRequest);
  console.log("rpcService.queue.length:", rpcService?.queue.length);
  console.log("rpcService: ", rpcService);
  console.log("activeComponent: ", activeComponent);

  useEffect(() => {
    if (!pxe) {
      console.error("pxe not found");
      return;
    }

    const rpcServiceInstance = new RpcService(accountStorage, pxe);
    setRpcService(rpcServiceInstance);

    return () => {
      rpcServiceInstance.destroy();
      setRpcService(null);
    };
  }, [accountStorage, pxe]);

  useEffect(() => {
    if (!rpcService) return;

    // Handler for queue updates
    const handleQueueUpdate = (queue: RpcQueueRequest[]) => {
      console.log("Queue updated:", queue);
      if (queue.length > 0) {
        const latestRequest = queue[queue.length - 1];
        setCurrentRequest(latestRequest);

        switch (latestRequest.rpcRequest.method) {
          case "aztec_requestAccounts":
            setActiveComponent("ConnectWallet");
            break;
          case "aztec_sendTransaction":
            setActiveComponent("ConfirmTx");
            break;
          default:
            setActiveComponent(null);
            break;
        }
      } else {
        setActiveComponent(null);
        setCurrentRequest(null);
      }
    };

    // Subscribe to the 'queueUpdated' event
    rpcService.on("queueUpdated", handleQueueUpdate);

    // Initialize with the current queue state
    handleQueueUpdate(rpcService.queue);

    // Cleanup the event listener on unmount or when rpcService changes
    return () => {
      rpcService.off("queueUpdated", handleQueueUpdate);
    };
  }, [rpcService]);

  // 1 have generic param for extraParams handleConfirm, e.g. ReuqestAccountParam, SendTxParam, etc...
  // 2 create executeMethod param that takes a. accStorage, request, extraParams

  const handleConfirm = async (extraParams?: ExtraParams) => {
    if (!rpcService || !currentRequest) return;

    const method: string = currentRequest.rpcRequest.method;
    const params = currentRequest.rpcRequest.params;

    console.log("method: ", method);
    console.log("params: ", params);

    // TODO: check if method is supported
    try {
      const methodResult = await rpcService.executeMethod(
        method,
        params,
        extraParams!
      );

      console.log("methodResult: ", methodResult);
      const result = rpcResult(
        { id: currentRequest.rpcRequest.id },
        methodResult
      );

      console.log("message: ", {
        requestId: currentRequest.requestId,
        data: result,
      });

      // just for testing, wait 30 seconds for sendTransaction to complete
      // if (method === "aztec_sendTransaction") {
      // 	await new Promise((resolve) => setTimeout(resolve, 30000));
      // }

      rpcService.postMessage(
        { requestId: currentRequest.requestId, data: result },
        currentRequest.requesterId, // This is the origin
        currentRequest.source
      );
    } catch (error) {
      console.log("error: ", error);

      const message = error instanceof Error ? error.message : String(error);
      console.log("message: ", message);

      const rpcErrorResult = rpcError(
        { id: currentRequest.rpcRequest.id },
        {
          code: -32000,
          message,
        }
      );

      console.log("rpcErrorResult: ", rpcErrorResult);

      // Send error response back to the app
      rpcService.postMessage(
        { requestId: currentRequest.requestId, data: rpcErrorResult },
        currentRequest.requesterId,
        currentRequest.source
      );

      currentRequest.promise.reject(error);
    } finally {
      rpcService.removeFromQueue(currentRequest.id);
    }
  };

  const handleReject = () => {
    if (!rpcService || !currentRequest) return;
    rpcService.removeFromQueue(currentRequest.id);
    currentRequest.promise.reject(new Error("User rejected the request"));
  };

  return (
    <>
      {activeComponent === "ConnectWallet" && currentRequest && (
        <ConnectWallet
          isDarkTheme={props.isDarkTheme}
          currentRequest={currentRequest}
          accountStorage={accountStorage}
          onConfirm={handleConfirm}
          onReject={handleReject}
        />
      )}
      {activeComponent === "ConfirmTx" && (
        <ConfirmTx onConfirm={handleConfirm} onReject={handleReject} />
      )}
    </>
  );
}
