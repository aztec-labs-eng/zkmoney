"use client";

import { useState, useEffect } from "react";

export function useSelectedPage(initialPage?: string) {
  const [selectedPage, setSelectedPage] = useState<string | undefined>(() => {
    // Initialize from localStorage if available, otherwise use the initialPage
    if (typeof window !== "undefined") {
      const storedPage = localStorage.getItem("selectedPage");
      return storedPage !== null ? storedPage : initialPage;
    }
    return initialPage;
  });

  useEffect(() => {
    // Update localStorage when selectedPage changes
    if (selectedPage !== undefined) {
      localStorage.setItem("selectedPage", selectedPage);
    } else {
      localStorage.removeItem("selectedPage");
    }
  }, [selectedPage]);

  const updateSelectedPage = (page: string | undefined) => {
    setSelectedPage(page);
  };

  return { selectedPage, updateSelectedPage };
}
