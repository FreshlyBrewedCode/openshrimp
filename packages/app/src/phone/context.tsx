import { createContext, useContext } from "react";

/**
 * This phone, for Settings › This phone: its name on the hub and how to forget it. Only the real
 * app has one (the mock has no phone).
 */
export interface ThisPhone {
  name: string;
  hub: string;
  /** Forget the key and the hub: the app goes back to "Add this phone". */
  forget(): Promise<void>;
}

const Ctx = createContext<ThisPhone | null>(null);
export const ThisPhoneProvider = Ctx.Provider;
export const useThisPhone = () => useContext(Ctx);
