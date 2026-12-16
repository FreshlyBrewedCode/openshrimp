import { GlobalRegistrator } from "@happy-dom/global-registrator";

// A DOM for the screen tests (happy-dom, test-only), registered on import: React DOM decides
// at its own import whether there is a DOM, so this module is imported before it. The test
// file unregisters it after its tests, so no other package's tests see a fake window.
if (!GlobalRegistrator.isRegistered)
  GlobalRegistrator.register({ url: "http://127.0.0.1/app/", width: 390, height: 844 });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// happy-dom answers media queries as a desktop with a mouse; the screens are tested as a phone
// (touch, no hover), as their words and layout are. `wideWindow` makes it a desktop's window.
const desktopMedia = window.matchMedia.bind(window);
let desktop = false;
window.matchMedia = (q: string) =>
  desktopMedia(
    desktop
      ? q
      : q
          .replace(/\(pointer: fine\)/g, "(pointer: coarse)")
          .replace(/\(hover: hover\)/g, "(hover: none)"),
  );
type HappyDom = { setViewport(v: { width: number; height: number }): void };
/** A desktop browser's window (`width` px wide, a mouse) for the next screens, or a phone's. */
export function wideWindow(width: number | null) {
  desktop = width !== null;
  (window as unknown as { happyDOM: HappyDom }).happyDOM.setViewport({
    width: width ?? 390,
    height: width ? 800 : 844,
  });
}

export const unregisterDom = () => GlobalRegistrator.isRegistered && GlobalRegistrator.unregister();
