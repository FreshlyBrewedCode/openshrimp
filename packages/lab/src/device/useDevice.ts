import { useEffect, useState, useSyncExternalStore } from "react";
import { DeviceClient } from "./client.ts";
import type { DeviceState } from "./state.ts";

/** A device client for `url` for as long as the component is mounted. */
export function useDevice(url: string): { client: DeviceClient; state: DeviceState } {
  const [client] = useState(() => new DeviceClient({ url }));
  useEffect(() => {
    client.start();
    return () => client.stop();
  }, [client]);
  const state = useSyncExternalStore(client.subscribe, client.getState);
  return { client, state };
}
