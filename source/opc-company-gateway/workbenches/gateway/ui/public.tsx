import { createRoot } from "react-dom/client";
import { Showcase } from "./views/showcase.js";
import type { ShowView } from "./views/showcase.js";

/** The whole program of the public page: it can ask for one address and nothing else. */
const load = async (): Promise<ShowView> => {
  const answer = await fetch("state", { cache: "no-store", redirect: "error" });
  if (!answer.ok) throw Error("closed");
  return (await answer.json()) as ShowView;
};
createRoot(document.getElementById("root")!).render(<Showcase load={load} />);
