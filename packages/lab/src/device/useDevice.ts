import { useEffect, useState, useSyncExternalStore } from "react";
import { loadLink } from "@openshrimp/link";
import { DeviceClient } from "./client.ts";
import { fetchHubKey, simulatorSeed } from "./secure.ts";
import type { DeviceState } from "./state.ts";

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/**
 * A device client for `url` for as long as the component is mounted. It speaks protocol
 * version 3 (encrypted) when the hub gives its link key (secure.ts), else version 2.
 */
export function useDevice(url: string): { client: DeviceClient; state: DeviceState } {
  const [client] = useState(
    () =>
      new DeviceClient({
        url,
        secure: { link: loadLink, hubKey: (u) => fetchHubKey(u), seed: simulatorSeed(storage()) },
      }),
  );
  useEffect(() => {
    client.start();
    return () => client.stop();
  }, [client]);
  const state = useSyncExternalStore(client.subscribe, client.getState);
  return { client, state };
}
