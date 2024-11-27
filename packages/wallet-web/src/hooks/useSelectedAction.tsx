"use client";

import { useState, useEffect } from "react";

export function useSelectedAction(initialAction?: string) {
  const [selectedAction, setSelectedAction] = useState<string | undefined>(
    () => {
      // Initialize from localStorage if available, otherwise use the initialAction
      if (typeof window !== "undefined") {
        const storedAction = localStorage.getItem("selectedAction");
        return storedAction !== null ? storedAction : initialAction;
      }
      return initialAction;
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

  const updateSelectedAction = (action: string | undefined) => {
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
