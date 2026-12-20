"use client";

import { useTheme, ViewSwitch } from "@/components/shell";

export default function RoadmapHeader() {
  const [, toggleTheme] = useTheme();

  return (
    <header className="top">
      <h1>Command Center</h1>
      <ViewSwitch view="roadmap" />
      <span className="spacer" />
      <button className="ghost" onClick={toggleTheme}>Toggle theme</button>
    </header>
  );
}
