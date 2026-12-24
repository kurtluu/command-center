import type { Metadata } from "next";
import AgentOpsView from "@/components/AgentOpsView";

export const metadata: Metadata = { title: "Agent Ops · Command Center" };

export default function AgentsPage() {
  return <AgentOpsView />;
}
