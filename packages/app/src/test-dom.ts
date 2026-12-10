import { GlobalRegistrator } from "@happy-dom/global-registrator";

// A DOM for the screen tests (happy-dom, test-only), registered on import: React DOM decides
// at its own import whether there is a DOM, so this module is imported before it. The test
// file unregisters it after its tests, so no other package's tests see a fake window.
if (!GlobalRegistrator.isRegistered)
  GlobalRegistrator.register({ url: "http://127.0.0.1/app/", width: 390, height: 844 });
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export const unregisterDom = () => GlobalRegistrator.isRegistered && GlobalRegistrator.unregister();
