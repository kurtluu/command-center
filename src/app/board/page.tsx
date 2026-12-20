import type { Metadata, Viewport } from "next";
import BoardInstall from "@/components/BoardInstall";
import BoardView from "@/components/BoardView";
import styles from "./mobile.module.css";

export const metadata: Metadata = {
  title: "Board · Command Center",
  icons: { apple: { url: "/pwa/apple-touch-icon.png", sizes: "180x180" } },
};

export const viewport: Viewport = { themeColor: "#0b0b0b" };

export default function Page() {
  return <div className={`board-page ${styles.mobile}`} style={{ display: "contents" }}>
    <BoardInstall />
    <BoardView />
  </div>;
}
