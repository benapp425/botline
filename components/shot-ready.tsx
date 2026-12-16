"use client";

import { useEffect } from "react";

export function ShotReady() {
  useEffect(() => {
    document.documentElement.dataset.shotReady = "true";
    return () => {
      delete document.documentElement.dataset.shotReady;
    };
  }, []);
  return null;
}
