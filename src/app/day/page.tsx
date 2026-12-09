import type { Metadata } from "next";
import DayView from "@/components/DayView";

export const metadata: Metadata = { title: "Today · Command Center" };

export default function Page() {
  return <DayView />;
}
