import { createFileRoute } from "@tanstack/react-router";
import WatchHubPage from "@/components/watch/WatchHubPage";

export const Route = createFileRoute("/watch")({
  component: WatchHubPage,
});
