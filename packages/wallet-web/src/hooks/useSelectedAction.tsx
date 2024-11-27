"use client";

import { useState, useEffect } from "react";
import { Action } from "src/contexts";

export function useSelectedAction(initialAction?: Action) {
  const [selectedAction, setSelectedAction] = useState<Action | undefined>(
    () => {
      // Initialize from localStorage if available, otherwise use the initialAction
      if (typeof window !== "undefined") {
        const storedAction = localStorage.getItem("selectedAction");
        return storedAction !== null ? (storedAction as Action) : initialAction;
      }
      return initialAction as Action | undefined;
    }
  );

  useEffect(() => {
    // Update localStorage when selectedAction changes
    if (selectedAction !== undefined) {
      localStorage.setItem("selectedAction", selectedAction);
    } else {
      localStorage.removeItem("selectedAction");
    }
  }, [selectedAction]);

  const updateSelectedAction = (action: Action | undefined) => {
    setSelectedAction(action);
  };

  const isAssetAction = (method: string): boolean => {
    return (
      method === "send" ||
      method === "shield" ||
      method === "unshield" ||
      method === "receive"
    );
  };

  return { selectedAction, updateSelectedAction, isAssetAction };
}
