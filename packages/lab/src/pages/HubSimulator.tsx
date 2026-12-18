import { SHELF_WIDGET } from "@openshrimp/protocol";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { describeLink, hubUrl } from "../device/hub-url.ts";
import { servedByHub } from "../device/served.ts";
import { canvasMeasure } from "../render/measure.ts";
import { withAnswer } from "../render/answered.ts";
import { useDevice } from "../device/useDevice.ts";
import { type DeviceButton, type Press } from "../sim/Device.tsx";
import { frameAt, layersAt } from "../sim/motion.ts";
import { frameOf } from "../sim/frame.ts";
import { IN_USE_EVERY_MS, leftHold, lookedAt, putAwayOf } from "../sim/hold.ts";
import { HoldMark, usePutAwayHold } from "../sim/HoldMark.tsx";
import {
  ContentMotionPicker,
  SceneInfo,
  TouchHelp,
  ClearRow,
  Screens,
  SourceSwitch,
  useContentMotion,
  useReducedMotion,
  type Source,
} from "../sim/parts.tsx";
import { dotsAt } from "../sim/dots.ts";
import { clearOf } from "../sim/clear.ts";
import { useMotion, type WidgetInput } from "../sim/SceneView.tsx";
import { Overlay } from "../sim/Overlay.tsx";
import { CardView, EmptyMark, PairView, Strip, UpdateCardView } from "../sim/Splash.tsx";
import * as updateAsk from "../device/update.ts";
import { emptyStep, handing, splashStart, stepSplash, type SplashView } from "../sim/splash.ts";
import { EMPTY_SCENE } from "../device/state.ts";
import { renderable } from "../device/renderable.ts";
import {
  GO_BACK_ID,
  goBackDefine,
  olderDetail,
  olderScene,
  olderVersions,
  olderWord,
} from "../device/lifeline.ts";
import { TRUST_ID, TRUST_SCENE, QUESTION_YES_BY_TAP, trustDefine } from "../device/trust.ts";
import { LONG_PRESS_MS } from "../sim/Device.tsx";
import {
  cover as coverOverlay,
  createOverlay,
  hear,
  hubTalk,
  finger,
  isOpen,
  listen,
  lost,
  overlayLayer,
  poll,
  press,
  shows,
  secondPress,
  stop as stopOverlay,
  touch as touchOverlay,
  welcome,
  windowPassed,
  type DoublePress,
  type OverlayEvent,
  type OverlayState,
} from "../sim/overlay.ts";
import { useButtonKeys } from "../sim/useButtonKeys.ts";
import { firstLayer, screenCover, type CardName, type Layer } from "../sim/screen.ts";
import { RowTouch } from "../sim/rows.ts";
import { LIVE_MS, sceneAction, type Touch } from "../sim/touch.ts";
import {
  aloneFull,
  drawnSpecs,
  gridFollow,
  gridPoint,
  gridPress,
  gridTouch,
  NO_GRID,
  shelfChoice,
  type GridLocal,
} from "../sim/grid.ts";

/**
 * The simulator as a real device: scenes and widgets come from the hub (`../device/`), the
 * three buttons and touches go to it as events, and nothing is played locally. The hub decides
 * everything the person sees, so there are no playback controls here. Before and between the
 * hub's scenes it shows the device's own moments as the board does (#147, `sim/splash.ts`): the
 * title card while it connects ("Connected" held 1.2 s, then the first pane grows over it), the
 * pairing screens, the celebration and "Here I am.", the "Reconnecting" strip, the sleeping card,
 * and with no widget at all the empty state's small shrimp.
 */
export function HubSimulator({ onSource }: { onSource: (source: Source) => void }) {
  const url = useMemo(
    () =>
      hubUrl({
        search: location.search,
        protocol: location.protocol,
        host: location.host,
        servedByHub: servedByHub(),
      }),
    [],
  );
  // `?protocol=5`: pretend to speak another message version (a shrimp newer or older than the
  // hub), to see the lifeline and "Your hub is older …" (device/lifeline.ts).
  const protocol = useMemo(() => {
    const p = Number(new URLSearchParams(location.search).get("protocol"));
    return Number.isInteger(p) && p > 0 ? p : undefined;
  }, []);
  const { client, state } = useDevice(url, protocol);
  const reduced = useReducedMotion();

  const [contentMotion, setContentMotion] = useContentMotion();
  // The animation clock: always running, so transitions move and time values tick; slower to
  // watch a transition (the hub's clock and time values are not slowed).
  const [speed, setSpeed] = useState(1);
  const [anim, setAnim] = useState(0);
  // Real time for the overlay (its timers are the device's: never slowed).
  const [wall, setWall] = useState(0);
  useEffect(() => {
    let last = performance.now();
    let raf = requestAnimationFrame(function frame(t) {
      const dt = Math.min(250, t - last) * speed;
      last = t;
      setAnim((a) => a + dt);
      setWall(t);
      raf = requestAnimationFrame(frame);
    });
    return () => cancelAnimationFrame(raf);
  }, [speed]);

  // "Trust firmware from <hub>?" (ADR 0015; device/trust.ts): the device's own question, full
  // screen over the hub's scene until a press answers it, as on the board.
  const trust = state.trust;
  // The device's own question on screen now (the trust question, or "Your hub is older" and
  // "Downgrade?"), in the core's one order (`shrimp_core::screen::Layer`): one opens only while
  // the overlay is closed and nothing above it wants the screen, and gives way (unanswered) to
  // what outranks it, an overlay approval included (`Control::give_way`), coming back with its
  // guard restarted. The tick below decides it.
  const [up, setUp] = useState<"trust" | "older" | "question" | null>(null);
  const upRef = useRef<"trust" | "older" | "question" | null>(null);
  // "Update?" (design round 10, device/update.ts): the hub's own offer (`device update --ask`)
  // asks on the screen when it is its turn, the shrimp is calm and nothing was pressed or
  // touched for a minute; a hold of left or right (or a tap on a pill) answers it.
  // Since the page loaded (`performance.now()`'s zero), then the last press or touch.
  const lastInput = useRef(0);
  // When each button went down (the held pill's fill), and whether one is down (the tick).
  const [downAt, setDownAt] = useState<Partial<Record<DeviceButton, number>>>({});
  const anyDown = useRef(false);
  // A finger on the glass (from its down to its gesture or cancel).
  const touching = useRef(false);
  const questionUp = up === "question" || updateAsk.onScreen(state.updateAsk, wall);
  const trustUp = up === "trust";
  const trustSpec = useMemo(
    () =>
      trust ? renderable(trustDefine(trust.hub, trust.changed, trust.fingerprint ?? "…")) : null,
    [trust],
  );
  // "Older hub", then "Downgrade to <version>?" (ADR 0015, section 5; design round 10's H1;
  // device/lifeline.ts): the device's own card, standing while the hub keeps the shrimp on the
  // lifeline, and the question its pill opens, when the order gives them the screen (`up`,
  // above): the trust question and an approval go first.
  const older = up === "older" ? state.older : null;
  const olderSpec = useMemo(() => {
    if (older?.page !== "go-back") return null;
    const d = goBackDefine(older.view);
    return d ? { id: d.id, spec: renderable(d) } : null;
  }, [older]);
  // A choice made here shows confirmed (the "got it") until the hub takes the widget away.
  const widgets = useMemo(
    () => ({
      ...Object.fromEntries(
        Object.entries(state.widgets).map(([id, w]) => [id, withAnswer(w.spec, w.answered)]),
      ),
      ...(trustSpec ? { [TRUST_ID]: trustSpec } : {}),
      ...(olderSpec ? { [olderSpec.id]: olderSpec.spec } : {}),
    }),
    [state.widgets, trustSpec, olderSpec],
  );
  // The device's own moments (#147), stepped by the page's timer (`sim/splash.ts`
  // `stepSplash`): the view, the card the first pane grows over, the hand-over and its shrimp.
  const [sp, setSp] = useState(() => splashStart(0));
  const [large, setLarge] = useState(false);
  const view: SplashView = sp.view;
  const devNow = sp.now;
  const handingNow = handing(sp, devNow);
  // The hub's scene only once the splash gives way (so its first pane grows over the card).
  const shownScene = olderSpec
    ? olderScene(olderSpec.id)
    : older
      ? EMPTY_SCENE
      : view.kind === "scene" && !handingNow
        ? trustUp
          ? TRUST_SCENE
          : state.scene
        : EMPTY_SCENE;
  // The overlay (below) for drawing: while the shrimp is up, the scene underneath changes as a
  // cut under the dim (the board's cheap path), and moves again once it has sunk.
  const [ov, setOv] = useState<OverlayState>(createOverlay);
  // The grids' device state (#222, `sim/grid.ts`): their pointers and an opened item, followed
  // after every scene and define; drawn in the grid's place, never sent.
  const [grid, setGrid] = useState<GridLocal>(NO_GRID);
  const hubSpecs = useMemo(
    () => Object.fromEntries(Object.entries(state.widgets).map(([id, w]) => [id, w.spec])),
    [state.widgets],
  );
  const gridNow = gridFollow(grid, state.scene, hubSpecs);
  // Kept as followed (an opened item that closed stays closed): React's adjust-while-rendering
  // pattern, which settles at once (`gridFollow` returns the same state when nothing changes).
  if (gridNow !== grid) setGrid(gridNow);
  const drawn = useMemo(() => drawnSpecs(widgets, gridNow), [widgets, gridNow]);
  /** A short press the grid takes on the device (`Hub::press`): true when it took it. */
  // When the hub last heard the open shelf was in use (#252, `shelf::InUse`).
  const inUse = useRef(Number.NEGATIVE_INFINITY);
  const gridTakes = (button: DeviceButton) => {
    if (shownScene !== state.scene) return false;
    const g = gridPress(gridNow, state.scene, hubSpecs, button);
    if (g) setGrid(g);
    // A step on the open shelf: the hub hears it is in use, at most every 10 s (#252).
    const now = performance.now();
    if (g && aloneFull(state.scene) === SHELF_WIDGET && now - inUse.current >= IN_USE_EVERY_MS) {
      inUse.current = now;
      client.openShelf();
    }
    // The shelf (#252): middle brings the pointed widget back (`choose` on it).
    const c = !g && button === "middle" ? shelfChoice(gridNow, state.scene, hubSpecs) : null;
    if (c) client.choose(SHELF_WIDGET, c.element, c.value);
    return g !== null || c !== null;
  };
  const motion = useMotion(shownScene, drawn, anim, reduced || shows(ov, wall));
  const [sentence, setSentenceState] = useState("");
  const sentenceRef = useRef("");
  const setSentence = (v: string) => {
    sentenceRef.current = v;
    setSentenceState(v);
  };

  // The shrimp overlay (#118): the hub's talk state, the device's own step ahead of it, its
  // timers and the double press, as the board does it (`shrimp_core::overlay`). Real time.
  // `ovRef` is the truth (handlers read it at once); `ov` follows it for drawing.
  const ovRef = useRef(ov);
  const double = useRef<{ first: DoublePress; swallow: boolean }>({ first: null, swallow: false });
  const toHub = (e: OverlayEvent | null) => {
    if (!e) return;
    if (e.kind === "listen-start") client.listenStart();
    else if (e.kind === "listen-end") {
      client.listenEnd(sentenceRef.current.trim() || undefined);
      setSentence("");
    } else client.answerTalk(e.answer, e.approval, e.rev, "why" in e ? e.why : undefined);
  };
  const step = (f: (o: OverlayState) => [OverlayState, OverlayEvent | null]) => {
    const [next, e] = f(ovRef.current);
    ovRef.current = next;
    setOv(next);
    toHub(e);
  };
  // The hub's talk; when it turns this device's exchange to listening (a reply that awaits),
  // the device listens again by itself (`listen-start`), as after its own double press.
  // A `welcome` carries the talk state as it is (#100): the truth at once, but a link-lost
  // bubble stays its 5 s when the hub says idle (an older hub's welcome: idle, `named` false).
  useEffect(() => {
    const now = performance.now();
    if (state.talkVia === "welcome")
      step((o) => [welcome(o, state.named ? state.talk : null, now, canvasMeasure), null]);
    else step((o) => hubTalk(o, state.talk, now, canvasMeasure));
  }, [state.talk]);
  // The hub's `stop`: a listen of this device ends at once (busy and cap: the dots).
  useEffect(() => {
    const s = state.stopped;
    if (s) step((o) => [stopOverlay(o, s.reason, performance.now(), canvasMeasure), null]);
  }, [state.stopped]);
  // The link dropped: listening or thinking, the overlay says so and closes by itself.
  const wasConnected = useRef(false);
  useEffect(() => {
    const connected = state.link === "connected";
    if (wasConnected.current && !connected) {
      const next = lost(ovRef.current, performance.now(), canvasMeasure);
      ovRef.current = next;
      setOv(next);
    }
    wasConnected.current = connected;
  }, [state.link]);
  useEffect(() => {
    const next = hear(ovRef.current, sentence.trim() !== "", performance.now());
    ovRef.current = next;
    setOv(next);
  }, [sentence]);
  // The device's timers: the double press's window, no speech, an error bubble. One interval
  // for the page's life (the page renders every animation frame): it calls the latest `tick`.
  const tick = useRef(() => {});
  useEffect(() => {
    tick.current = () => {
      const now = performance.now();
      const d = double.current;
      if (windowPassed(d.first, now)) {
        d.first = null;
        if (!isOpen(ovRef.current) && !gridTakes("middle")) client.press("middle", "short");
      }
      // The device's own moments: one step on the device's clock (#147).
      const tr = motion.transition;
      setSp((m) => {
        const devNow = client.deviceNow();
        const start = m.start === 0 ? splashStart(devNow) : m;
        const n = stepSplash(start, {
          link: state.link,
          pairing: state.pairing,
          hub: client.pinned?.hub ?? null,
          clockOffset: state.clockOffset,
          large,
          moving: anim < tr.start + tr.ms,
          now: devNow,
          wall: now,
          measure: canvasMeasure,
        });
        return { ...n, now: devNow };
      });
      if (large && !(sp.view.kind === "pair" && sp.view.screen.kind === "large")) {
        if (!(sp.view.kind === "pair" && sp.view.screen.kind === "code")) setLarge(false);
      }
      // The device's own questions in the core's order: what outranks one takes the screen
      // from it (it closes unanswered), and one opens only while the overlay is closed.
      client.updateTick(now);
      // "Downgrade to <version>?" unanswered for 20 s: the "Older hub" card again.
      if (!anyDown.current && !touching.current) client.olderLapse(now);
      const ua = state.updateAsk;
      // One rule with the board (`update::ask::Around`): the open shelf is not calm, a hold of
      // left towards it or a finger on the glass (the edge swipe) not quiet.
      const around = {
        scene: state.link === "connected" && sp.view.kind === "scene" && !isOpen(ovRef.current),
        ask: frameOf(state.scene).panes.some(
          (p) => state.widgets[p.widget]?.define.status === "needs-you",
        ),
        shelf: aloneFull(state.scene) === SHELF_WIDGET,
        held: anyDown.current,
        touched: touching.current,
      };
      const calm = updateAsk.calm(around);
      const wanted = [
        overlayLayer(ovRef.current),
        state.trust ? "trust" : null,
        state.older ? "older" : null,
        updateAsk.onScreen(ua, now) || updateAsk.mayOpen(ua, now, calm, lastInput.current)
          ? "question"
          : null,
      ].filter((l): l is Layer => l !== null);
      const first = firstLayer(wanted);
      let mine = upRef.current;
      if (mine === "question" && !updateAsk.onScreen(ua, now)) mine = null;
      if (mine && (first !== mine || (mine === "question" && !calm))) {
        if (mine === "question") client.updateClose(now);
        mine = null;
      }
      if (
        !mine &&
        first === "question" &&
        updateAsk.mayOpen(ua, now, updateAsk.quiet(around), lastInput.current)
      ) {
        mine = "question";
        client.updateOpen(now);
      }
      if (
        !mine &&
        (first === "trust" || first === "older") &&
        !isOpen(ovRef.current) &&
        (first === "older" || sp.view.kind === "scene")
      ) {
        mine = first;
        if (first === "trust") client.trustSeen(now);
        else client.olderSeen(now);
      }
      if (mine !== upRef.current) {
        upRef.current = mine;
        setUp(mine);
      }
      // Whether the overlay can be seen (`shrimp_core::screen::cover`): a card, a pairing screen
      // or the trust question covers it; a listen ends, nothing reaches it, and its clock waits.
      const v = sp.view;
      const [seen, ce] = coverOverlay(
        ovRef.current,
        screenCover({
          card: v.kind === "card" ? (v.card.kind.replaceAll("-", "_") as CardName) : null,
          pairing: v.kind === "pair",
          control: mine === "trust" || mine === "older",
          ...(mine === "question" ? { card: "question" as CardName } : {}),
          lit: true,
        }),
        now,
      );
      toHub(ce);
      const [next, e] = poll(seen, now);
      if (next !== ovRef.current) {
        ovRef.current = next;
        setOv(next);
      }
      toHub(e);
    };
  });
  useEffect(() => {
    const id = setInterval(() => tick.current(), 25);
    return () => clearInterval(id);
  }, []);

  const [rows] = useState(() => new RowTouch());
  const onButtonDown = (button: DeviceButton) => {
    rows.present(null, performance.now());
    lastInput.current = performance.now();
    setDownAt((d) => ({ ...d, [button]: performance.now() }));
    const d = double.current;
    if (button !== "middle" || !secondPress(d.first, performance.now())) return;
    // The second press of a double press: the overlay opens as it goes down.
    d.first = null;
    d.swallow = true;
    step((o) => listen(o, performance.now()));
  };
  // The hold of left on the widget you look at (round 9, #251, #252), as the board does it: as it
  // goes down, on the hub's scene at rest and the widgets as sent (a grid, never its opened
  // item), what it would put away for this hub (`welcome`'s `shelf`) and whether it is the
  // ladder (the shelf at 1.6 s; at 0.8 s where nothing is looked at); only while the scene is
  // what the screen shows and nothing covers it (the overlay, the device's own questions).
  const holds = usePutAwayHold(
    () => {
      // "Update?" takes left's hold itself (Later): no put-away, no shelf under it.
      if (shownScene !== state.scene || isOpen(ovRef.current) || older || trustUp || questionUp)
        return null;
      const frame = frameOf(state.scene);
      const id = lookedAt(frame);
      // A grid with an item opened here (#244) puts nothing away (`Hub::put_away`).
      const how = id && gridNow.open !== id ? putAwayOf(hubSpecs[id], state.shelf) : null;
      const kind = leftHold(frame, how, state.shelf);
      return id && how ? { widget: id, how, kind } : { kind };
    },
    () => client.openShelf(),
  );
  const onButtonUp = (button: DeviceButton) => {
    setDownAt((d) => {
      const other = { ...d };
      delete other[button];
      return other;
    });
    holds.onUp();
  };
  const onButton = (button: DeviceButton, kind: Press) => {
    // Let go: the quiet minute of "Update?" counts from here.
    lastInput.current = performance.now();
    const d = double.current;
    if (button === "middle" && d.swallow) {
      d.swallow = false;
      return;
    }
    // "Update?": a whole hold of left (Later) or right (Update), begun a guard after it showed;
    // a short press does nothing. A middle hold opens nothing here.
    if (questionUp) {
      if (kind === "long" && button !== "middle")
        client.answerUpdate(
          button === "top" ? "later" : "update",
          performance.now() - LONG_PRESS_MS,
          "hold",
        );
      return;
    }
    // Released after 0.8 s: put away (`dismiss`), if it would still go the same way.
    const h = button === "top" && kind === "long" ? holds.take() : null;
    if (h?.widget && h.how) {
      if (gridNow.open !== h.widget && putAwayOf(hubSpecs[h.widget], state.shelf) === h.how)
        client.dismiss(h.widget);
      return;
    }
    // "Older hub": a short right (its pill) opens the question; nothing else does anything.
    // "Downgrade to <version>?" as the trust question: a whole hold begun a guard after it
    // appeared answers (left Cancel, right Go back, a middle hold leaves it: Cancel); a short
    // middle is Cancel. Nothing else reaches the hub.
    if (older) {
      const began = performance.now() - (kind === "long" ? LONG_PRESS_MS : 0);
      if (kind === "short") {
        if (button !== "top") client.answerOlder(button === "bottom", began, "press");
      } else if (button === "middle") client.answerOlder(false, began, "leave");
      else if (older.page === "go-back") client.answerOlder(button === "bottom", began, "hold");
      // On the card a hold is a press on its release (the board has no hold there).
      else if (button === "bottom") client.answerOlder(true, began, "press");
      return;
    }
    // The trust question: a hold answers it (left No, right Yes; a middle hold leaves it, a No),
    // if it began after the question appeared (a long press fires LONG_PRESS_MS after it went
    // down); a short press does nothing. Nothing else reaches the hub meanwhile.
    if (trustUp && view.kind === "scene") {
      if (kind === "long")
        client.answerTrust(button === "bottom", performance.now() - LONG_PRESS_MS, "hold");
      return;
    }
    if (isOpen(ovRef.current)) {
      // The overlay takes every press while it is open (a long one too: a hold means nothing
      // there, so its release is a short press on the device).
      if (button !== "middle" || kind === "short") step((o) => press(o, button, performance.now()));
      return;
    }
    // The code screen: middle shows the QR code alone, larger; any button goes back.
    if (view.kind === "pair" && (view.screen.kind === "large" || view.screen.kind === "code")) {
      if (view.screen.kind === "large" || (button === "middle" && kind === "short"))
        return setLarge(!large);
    }
    if (button === "middle" && kind === "short" && state.link === "connected") {
      // A double press means something here: the single press waits for the window.
      d.first = performance.now();
      return;
    }
    if (
      kind === "short" &&
      button !== "middle" &&
      shownScene === state.scene &&
      client.stepRows(button === "bottom")
    )
      return;
    // A grid alone full screen: left and right step its pointer, middle opens its item (#222).
    if (kind === "short" && gridTakes(button)) return;
    client.press(button, kind);
  };
  const touchDown = useRef(Number.NEGATIVE_INFINITY);
  const onTouch = (w: WidgetInput) =>
    w.widget === GO_BACK_ID
      ? w.event === "choose" && client.answerOlder(w.value === "yes", touchDown.current, "tap")
      : w.widget === TRUST_ID
        ? w.event === "choose" && client.answerTrust(w.value === "yes", touchDown.current, "tap")
        : w.event === "choose"
          ? client.choose(w.widget, w.element, String(w.value))
          : client.toggle(w.widget, w.element, w.value === true);
  // Touch (#145): the device's rule set on what is drawn now. Options answer only once the
  // scene has been at rest for LIVE_MS (on the animation clock).
  const [touchNote, setTouchNote] = useState("");
  const onGesture = (t: Touch) => {
    if (t.kind === "down") touchDown.current = performance.now();
    lastInput.current = performance.now();
    touching.current = t.kind === "down";
    // Check the current connection even if React has yet to commit its new view.
    const sceneTouch = shownScene === state.scene && !questionUp && !isOpen(ovRef.current);
    const action = rows.feed(t, sceneTouch ? client.getState().rows : null, performance.now());
    if (typeof action === "object") client.sendRow(action);
    if (action || t.kind === "down" || t.kind === "cancel") return;
    const what = t.kind === "tap" ? "tap" : `flick ${t.dir}`;
    // "Update?": a tap on a pill answers it (each from its half of the top band).
    if (questionUp) {
      const c = t.kind === "tap" ? updateAsk.choiceAt(t.x, t.y) : null;
      if (!c) return setTouchNote(`${what}: nothing (tap a pill)`);
      const took = client.answerUpdate(c, touchDown.current, "tap");
      return setTouchNote(
        took ? `${what}: ${c === "later" ? "Later" : "Update"}` : `${what}: nothing (too soon)`,
      );
    }
    // "Older hub": a tap on its pill opens the question; on the question a tap on Cancel (or a
    // flick up) brings the card back (a tap never says Yes), and nothing begun before it
    // appeared does anything.
    if (older) {
      const began = touchDown.current;
      // A gesture whose start was not seen fails closed.
      touchDown.current = Number.NEGATIVE_INFINITY;
      if (t.kind === "flick" && t.dir === "up") {
        const took = client.answerOlder(false, began, "leave");
        return setTouchNote(`${what}: ${took ? "leaves it" : "nothing"}`);
      }
      if (t.kind !== "tap") return setTouchNote(`${what}: nothing`);
      if (older.page === "older") {
        const pill = updateAsk.choiceAt(t.x, t.y) === "update";
        const took = pill && client.answerOlder(true, began, "tap");
        return setTouchNote(`${what}: ${took ? "Downgrade?" : "nothing (tap the pill)"}`);
      }
      const tr = motion.transition;
      const live = anim >= tr.start + tr.ms + LIVE_MS;
      const a = sceneAction(t, frameAt(tr, anim), widgets, live, client.now(), canvasMeasure);
      if (a.kind !== "answer" || a.widget !== GO_BACK_ID) return setTouchNote(`${what}: nothing`);
      const yes = a.value === "yes";
      const took = client.answerOlder(yes, began, "tap");
      return setTouchNote(
        took
          ? `${what}: Cancel, the card again`
          : yes
            ? `${what}: nothing (a tap never says Yes here: hold the right button)`
            : `${what}: nothing (it began before the question)`,
      );
    }
    if (state.pairing?.step === "stopped" && t.kind === "tap") {
      setTouchNote(`${what}: asks to pair again`);
      return client.press("middle", "short");
    }
    // The device's own moments (#147): a tap on the code shows it larger and back.
    if (view.kind === "pair") {
      const s = view.screen;
      if (t.kind === "tap" && (s.kind === "large" || (s.kind === "code" && t.y < 148))) {
        setLarge(!large);
        return setTouchNote(`${what}: the QR code ${large ? "with the digits" : "larger"}`);
      }
      if (t.kind === "tap" && s.kind === "cant-verify")
        return setTouchNote(`${what}: This shrimp (the control centre, on the device)`);
      return setTouchNote(`${what}: nothing`);
    }
    if (view.kind === "card") return setTouchNote(`${what}: nothing (the splash takes no tap)`);
    // The trust question: only a tap on No does something (a tap never says Yes:
    // QUESTION_YES_BY_TAP), and it stays on the device.
    if (trustUp) {
      const tr = motion.transition;
      const live = anim >= tr.start + tr.ms + LIVE_MS;
      const a = sceneAction(t, frameAt(tr, anim), widgets, live, client.now(), canvasMeasure);
      if (a.kind !== "answer" || a.widget !== TRUST_ID) return setTouchNote(`${what}: nothing`);
      const yes = a.value === "yes";
      const took = client.answerTrust(yes, touchDown.current, "tap");
      return setTouchNote(
        took
          ? `${what}: ${yes ? "Yes" : "No"} to the firmware key`
          : yes && !QUESTION_YES_BY_TAP
            ? `${what}: nothing (a tap never says Yes here: hold the right button)`
            : `${what}: nothing (it began before the question)`,
      );
    }
    if (isOpen(ovRef.current)) {
      setTouchNote(`${what}: the overlay's`);
      return step((o) => touchOverlay(o, t, performance.now()));
    }
    const tr = motion.transition;
    const live = anim >= tr.start + tr.ms + LIVE_MS;
    // The roster of a grid alone full screen takes taps here, as on the board (#223): only
    // while the screen shows the scene the hub sent (as `gridTakes`).
    const roster = shownScene === state.scene ? gridTouch(gridNow, state.scene, hubSpecs) : null;
    const a = sceneAction(
      t,
      frameAt(tr, anim),
      widgets,
      live,
      client.now(),
      canvasMeasure,
      undefined,
      roster,
      state.shelf,
    );
    switch (a.kind) {
      case "none":
        return setTouchNote(`${what}: nothing`);
      case "tap":
        setTouchNote(`${what}: ${a.widget} (tap)`);
        return client.tap(a.widget);
      case "answer":
        setTouchNote(`${what}: answers ${a.widget} with ${a.value}`);
        if (a.widget === TRUST_ID)
          return void client.answerTrust(a.value === "yes", touchDown.current, "tap");
        return client.choose(a.widget, a.element, a.value);
      case "step":
        setTouchNote(`${what}: ${a.button === "bottom" ? "next (right)" : "previous (left)"}`);
        return onButton(a.button, "short");
      case "dismiss":
        setTouchNote(`${what}: dismisses ${a.widget}`);
        return client.dismiss(a.widget);
      case "tiles":
        return setTouchNote(`${what} from the top edge: the tiles (on the device)`);
      case "point": {
        const g = gridPoint(gridNow, state.scene, hubSpecs, a.index);
        if (g) setGrid(g);
        return setTouchNote(`${what}: points at item ${a.index + 1} of the grid`);
      }
      case "open":
        setTouchNote(`${what}: ${roster?.open ? "back to the grid" : "opens the pointed item"}`);
        // A middle press waiting for its double-press window is this same middle (one toggle).
        double.current.first = null;
        return void gridTakes("middle");
      case "shelf":
        setTouchNote(`${what} from the left edge: the shelf opens`);
        return client.openShelf();
      case "bring":
        setTouchNote(`${what}: brings the pointed widget back`);
        double.current.first = null;
        return void gridTakes("middle");
    }
  };
  const pressed = useButtonKeys(onButton, undefined, onButtonDown, onButtonUp, holds.holdOf);
  useEffect(() => {
    anyDown.current = pressed.size > 0;
  }, [pressed]);
  const talk = state.talk;
  const bare = new URLSearchParams(location.search).has("bare");
  const frame = frameAt(motion.transition, anim);
  const moving = anim < motion.transition.start + motion.transition.ms;
  // A move that began on an empty screen: the empty state's shrimp stays under the first pane.
  const fromEmpty =
    moving && frameAt(motion.transition, motion.transition.start).panes.length === 0;
  // Over the screen: a pairing screen, the hand-over, the strip, or the hub's overlay.
  // "Update?" over everything of the hub's (its own card, `sim/Splash.tsx`); a hold fills its
  // pill from the hold's mark (0.3 s) to its answer (0.8 s).
  const asked = state.updateAsk.asked;
  const held = (["top", "bottom"] as const).find((b) => pressed.has(b));
  const heldMs = held !== undefined ? wall - (downAt[held] ?? wall) : 0;
  const fill: [updateAsk.Choice, number] | null =
    held !== undefined && heldMs >= 300 && asked?.stage.kind === "shown"
      ? [held === "top" ? "later" : "update", Math.min(100, ((heldMs - 300) / 500) * 100)]
      : null;
  const questionCard =
    questionUp && asked ? (
      <UpdateCardView
        card={{
          kind: "question",
          ask: {
            version: asked.version,
            covers: "this shrimp",
            fill,
            chosen: updateAsk.chosen(state.updateAsk, wall),
          },
        }}
      />
    ) : null;
  // "Older hub" (its own card, `sim/Splash.tsx`), the question its pill opens drawn as a scene.
  const olderCard =
    older?.page === "older" ? (
      <UpdateCardView
        card={{
          kind: "older",
          older: {
            word: olderWord(older.view),
            line: olderDetail(older.view),
            versions: olderVersions(older.view),
            pill: older.view.back !== null,
          },
        }}
      />
    ) : null;
  const overlay =
    questionCard ??
    olderCard ??
    (olderSpec ? null : handingNow ? (
      <>
        <PairView screen={{ kind: "paired", hub: sp.pairedWith }} />
        <Overlay overlay={sp.hello} now={wall} />
      </>
    ) : view.kind === "pair" ? (
      <PairView screen={view.screen} />
    ) : (
      <>
        {view.kind === "scene" && view.strip && <Strip hub={client.pinned?.hub ?? null} />}
        {ov.cover === "seen" && <Overlay overlay={ov} now={wall} />}
      </>
    ));
  // Under the panes: the card (the first pane grows over it), or with no widget at all the
  // empty state's shrimp, stepping by the device's clock.
  const under = older ? null : view.kind === "card" ? (
    <CardView card={view.card} />
  ) : view.kind === "scene" && moving && sp.lastCard && frame.panes.length > 0 ? (
    <CardView card={sp.lastCard} />
  ) : view.kind === "scene" && !view.strip && (frame.panes.length === 0 || fromEmpty) ? (
    <EmptyMark step={emptyStep(devNow - sp.start)} />
  ) : null;
  const layers = layersAt(motion, anim, reduced, contentMotion !== "snap");
  const candidate = shownScene === state.scene && !moving ? state.rows?.page : null;
  const page =
    candidate && frame.panes[0]?.widget === candidate.widget && hubSpecs[candidate.widget]
      ? candidate
      : null;
  if (page) {
    const spec = hubSpecs[page.widget]!;
    const f = state.rows?.feedback;
    layers.set(page.widget, {
      spec,
      mix: 1,
      checklist: {
        first: page.first,
        feedback:
          f && f.widget === page.widget && devNow < f.until
            ? f.stale
              ? ["List changed.", "Check again."]
              : ["Couldn't confirm save.", "Check the list."]
            : undefined,
      },
    });
  }

  // Commit a resting picture before starting its guard. Covers invalidate the receipt
  // locally, even if the same offer and identical pixels return without a hub message.
  const [wake, setWake] = useState(0);
  useLayoutEffect(() => {
    const reset = () => {
      rows.present(null, performance.now());
      setWake((n) => n + 1);
    };
    document.addEventListener("visibilitychange", reset);
    window.addEventListener("blur", reset);
    window.addEventListener("focus", reset);
    return () => {
      document.removeEventListener("visibilitychange", reset);
      window.removeEventListener("blur", reset);
      window.removeEventListener("focus", reset);
    };
  }, [rows]);
  const receipt =
    page?.offer &&
    state.link === "connected" &&
    state.talk.state === "idle" &&
    !shows(ov, wall) &&
    !questionUp &&
    !Object.keys(downAt).length &&
    view.kind === "scene" &&
    !view.strip
      ? page
      : null;
  useLayoutEffect(() => {
    if (!receipt || document.hidden) return;
    // A single animation callback can run before the first paint of this commit.
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => {
        if (!document.hidden && client.getState().rows?.page === receipt)
          rows.present(receipt, performance.now());
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      rows.present(null, performance.now());
    };
  }, [client, rows, receipt, wake, downAt]);
  const screens = (
    <Screens
      frame={frame}
      dots={dotsAt(motion.dots, frame, anim)}
      layers={layers}
      now={client.now()}
      pressed={pressed}
      onButton={onButton}
      onButtonDown={onButtonDown}
      onButtonUp={onButtonUp}
      holdOf={holds.holdOf}
      onTouch={onTouch}
      onGesture={onGesture}
      onMove={(x, y) => rows.move(x, y)}
      onContact={(down) => step((o) => [finger(o, down, performance.now()), null])}
      contentMotion={contentMotion}
      bare={bare}
      overlay={overlay}
      hold={<HoldMark hold={holds.hold} frame={frame} widgets={hubSpecs} now={client.now()} />}
      under={under}
    />
  );
  if (bare) return <div className="sim-bare">{screens}</div>;

  const link = describeLink(state, url);
  return (
    <div className="sim" data-source="hub" data-link={state.link}>
      {screens}
      <div className="sim-panel">
        <SourceSwitch value="hub" onChange={onSource} />
        <output className={`sim-link ${link.ok ? "ok" : "down"}`}>
          <i aria-hidden="true" />
          <span>{link.text}</span>
        </output>
        {client.pinned && (
          <p className="desc sim-pair">
            Paired with {client.pinned.hub} as “{client.pinned.name}” (this browser keeps the key).{" "}
            <button type="button" className="sim-forget" onClick={() => client.forgetHub()}>
              Forget hub
            </button>
          </p>
        )}
        <p className="desc">
          The screen shows what the hub sends. Buttons and touches go back to it. Agents, MCP tools
          and the HTTP API change it; see docs/agents/hub.md.
        </p>
        <form
          className="talk-say"
          onSubmit={(e) => {
            e.preventDefault();
            const text = sentence.trim();
            if (!text) return;
            // Listening: this is what was said (the middle button sends it, so does Enter).
            if (ov.talk.state === "listening")
              return step((o) => press(o, "middle", performance.now()));
            client.say(text);
            setSentence("");
          }}
        >
          <input
            value={sentence}
            onChange={(e) => setSentence(e.target.value)}
            placeholder="Say something to the shrimp"
            aria-label="Say something to the shrimp"
            maxLength={500}
          />
          <button type="submit" disabled={state.link !== "connected"}>
            Say
          </button>
        </form>
        <p className="desc talk-help">
          Talking: press the middle button twice to open the shrimp; type here (it stands in for
          your voice), then the middle button sends it. Left dismisses; on a question left is No and
          right is Yes. {talk.state !== "idle" ? `The shrimp: ${talk.state}.` : ""}
        </p>
        <TouchHelp note={touchNote} />
        <ClearRow tile={clearOf(state.scene)} onClear={() => client.clear()} />
        <label className="sim-row">
          <span>Motion speed</span>
          <select
            value={speed}
            onChange={(e) => setSpeed(Number(e.target.value))}
            aria-label="Motion speed"
          >
            {[0.1, 0.25, 0.5, 1].map((v) => (
              <option key={v} value={v}>
                {v}×
              </option>
            ))}
          </select>
        </label>
        <SceneInfo scene={state.scene} />
        <ContentMotionPicker value={contentMotion} onChange={setContentMotion} />
      </div>
    </div>
  );
}
