export { Agents, AgentReport, agentWidget, AGENT_STATES, type AgentState } from "./agents.ts";
export { compile, convert, diff, shapeOf, type CompiledWidget } from "./compile.ts";
export {
  allowedHosts,
  configDir,
  dataDir,
  DEFAULT_APP_DIR,
  DEFAULT_LAB_DIR,
  DEFAULT_PORT,
  HOST,
  lanListen,
  resolvePort,
} from "./config.ts";
export {
  challenge,
  checkSignIn,
  describeDevice,
  fingerprint,
  isSmallOrderKey,
  memoryDirectory,
  SIGN_IN_FAIL_DELAY_MS,
  verifyEd25519,
  type DeviceDirectory,
  type DeviceIdentity,
  type Paired,
} from "./device-auth.ts";
export {
  DeviceStore,
  isPhone,
  kindOf,
  loadHubId,
  parseDeviceKey,
  type DeviceRecord,
} from "./devices.ts";
export {
  LINK_KEY_FILE,
  linkKeyFrom,
  loadLinkKey,
  memoryLinkKey,
  type LinkKey,
} from "./link-key.ts";
export { FRAME1_TIMEOUT_MS, HubLinkSession } from "./secure-link.ts";
export { QUESTION_TAKES_MS } from "./bubble-time.ts";
export {
  Hub,
  mayTalk,
  NOTE_MS,
  noteMs,
  PATCH_INTERVAL_MS,
  systemClock,
  type Clock,
  type DeviceHandle,
  type DeviceLink,
  type Outcome,
} from "./hub.ts";
export {
  MANIFEST_VERSIONS_KEPT,
  MAX_MANIFEST_BYTES,
  MAX_STORE_BYTES,
  openData,
  type Data,
} from "./data.ts";
export {
  MAX_OWNER_BYTES,
  Scheduler,
  type FireOutcome,
  type Firing,
  type ScheduleEntry,
  type ScheduleHandler,
  type ScheduleInput,
} from "./schedule.ts";
export { DocStore, TooLargeError, VersionedStore } from "./store.ts";
export { callTool, handleMcp, MCP_SERVER_NAME, toolList } from "./mcp.ts";
export {
  APP_CSP,
  APP_PATH,
  appCsp,
  hasApp,
  hasLab,
  overHttps,
  serveApp,
  serveStatic,
} from "./static.ts";
export {
  AGENTS_PATH,
  DEVICE_PATH,
  LINK_KEY_PATH,
  MCP_PATH,
  serve,
  type Serving,
} from "./server.ts";
export { TokenStore } from "./tokens.ts";
/** For tests of other packages (the lab's end-to-end runs): a scripted brain, no model. */
export { FakeBrain, type FakeTurn } from "./brain/index.ts";
/** For the lab's end-to-end runs of talking: speech to text without a model, and the timings. */
export { FakeSpeech } from "./voice/fake.ts";
export { MAX_UTTERANCE_MS } from "./voice/intake.ts";
export { BUBBLES, replyAwaitsMs } from "./talk.ts";
export {
  MAX_FAILURES,
  Pairing,
  WINDOW_MS,
  type NewDevice,
  type PairingChannel,
  type PairingEvent,
  type PairingFlow,
  type PairingSecret,
  type PendingPairing,
} from "./pairing.ts";
export { handlePair, LoopbackFlow, PAIR_PATH } from "./pair-api.ts";
export { pairCommand, proposedName, type PairOptions } from "./cli-pair.ts";
export { handlePhone, JoinFlow, PHONE_PATH, PHONE_WINDOW_MS } from "./phone-api.ts";
export { isSecureOrigin, phoneCommand, terminalQr, type PhoneOptions } from "./cli-phone.ts";
export { OWNER_HELLO_MS, OWNER_TICK_MS, OwnerService } from "./owner/service.ts";
export { SETTLED_KEEP_MS } from "./owner/asks.ts";
export { SUBMIT_WAIT_MS } from "./owner/pair-flow.ts";
export { MemorySecretStore } from "./secrets/memory.ts";
export { loopbackCaller } from "./update/cli-update.ts";
export { trustFirmwareCommand } from "./update/cli-trust.ts";
export { keyFingerprint } from "./update/trust.ts";
export { firmwareKey } from "./update/firmware-key.ts";
export { buildTestImage, checkImage } from "./update/image.ts";
export { manifestFor, signManifest } from "./update/manifest.ts";
