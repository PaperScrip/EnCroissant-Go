import type { Dispatch, SetStateAction } from "react";
import { createTab, type Tab } from "@/utils/tabs";
import { registerWatchTab, type WatchTabInfo } from "@/utils/lichess/watch";

export async function openLichessWatchTab(opts: {
  info: WatchTabInfo;
  tabName: string;
  setTabs: Dispatch<SetStateAction<Tab[]>>;
  setActiveTab: Dispatch<SetStateAction<string | null>>;
}): Promise<string> {
  const newTabId = await createTab({
    tab: { name: opts.tabName, type: "analysis" },
    setTabs: opts.setTabs,
    setActiveTab: opts.setActiveTab,
  });
  registerWatchTab(newTabId, opts.info);
  window.dispatchEvent(new Event("ec-watch-registered"));
  return newTabId;
}
