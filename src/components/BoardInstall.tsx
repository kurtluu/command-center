"use client";

import { useEffect } from "react";

export default function BoardInstall() {
  useEffect(() => {
    if (process.env.NODE_ENV !== "production" || !("serviceWorker" in navigator)) return;
    navigator.serviceWorker.register("/board-sw.js").catch(error => {
      console.warn("Could not register the board service worker:", error);
    });
  }, []);
  return null;
}
