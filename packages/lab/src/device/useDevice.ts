import { useEffect, useState, useSyncExternalStore } from "react";
import { loadLink } from "@openshrimp/link";
import { DeviceClient } from "./client.ts";
import { fetchDevKey, pinStore, simulatorSeed } from "./secure.ts";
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
 * version 3 (encrypted): to the hub it paired with, else (a hub under `--dev`) without pairing,
 * else it pairs: its screen shows the six digits to type on the hub (#125). `protocol`: the message
 * version it pretends to speak (the page's `?protocol=`; lifeline.ts).
 */
export function useDevice(
  url: string,
  protocol?: number,
): { client: DeviceClient; state: DeviceState } {
  const [client] = useState(() => {
    const kept = storage();
    return new DeviceClient({
      url,
      ...(protocol !== undefined ? { protocol } : {}),
      secure: {
        link: loadLink,
        seed: simulatorSeed(kept),
        pins: pinStore(kept),
        devKey: (u) => fetchDevKey(u),
      },
    });
  });
  useEffect(() => {
    client.start();
    // A page put away (navigated from, kept in the back/forward cache) closes its link, so a
    // pairing session does not hold the hub's one slot from a page nobody sees.
    const hide = () => client.stop();
    const show = (e: PageTransitionEvent) => e.persisted && client.start();
    window.addEventListener("pagehide", hide);
    window.addEventListener("pageshow", show);
    return () => {
      window.removeEventListener("pagehide", hide);
      window.removeEventListener("pageshow", show);
      client.stop();
    };
  }, [client]);
  const state = useSyncExternalStore(client.subscribe, client.getState);
  return { client, state };
}
