import BoardView from "@/components/BoardView";

export const metadata = { title: "Board · Command Center" };

export default function Page() {
  return <div className="board-page" style={{ display: "contents" }}><BoardView /></div>;
}
