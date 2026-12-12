import { drawDevice } from "./device";

function element<T extends Element = HTMLElement>(selector: string) {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error("Missing landing page element " + selector);
  return node;
}
const traveler = element<SVGSVGElement>(".portrait");
const stars = element<SVGGElement>(".stars"),
  bubbles = element<SVGGElement>(".bubbles");
const core = element(".core");
const stage = element(".stage");
const assembly = element(".assembly");
const intro = element(".intro");
const question = element(".copy");
const schedule = element(".schedule");
const badge = element(".app-icon");
const wipe = element(".wipe");
const finale = element(".finale");
const toggle = element<HTMLButtonElement>(".schedule button");
const canvas = element<HTMLCanvasElement>("canvas");
const mobile = matchMedia("(max-aspect-ratio:9/10)");
const reduced = matchMedia("(prefers-reduced-motion:reduce)");
const layers = [...document.querySelectorAll<HTMLElement>("[data-depth]")];
const mark = {
  shell: new Path2D(element<SVGPathElement>(".shell path").getAttribute("d")!),
  feelers: new Path2D(element<SVGPathElement>(".feelers path").getAttribute("d")!),
};
const clamp = (v: number) => Math.min(1, Math.max(0, v));
function ease(value: number) {
  const t = clamp(value);
  return t * t * (3 - 2 * t);
}
const blend = (a: number, b: number, t: number) => a + (b - a) * t;
// Placement within each illustration, expressed in fractions of the artboard.
const stops = (
  [
    [".origin", 0.5, 0.5, 1],
    [".network", 0.5, 0.5, 0.29],
    [".stack", 0.865, 0.195, 0.25],
    [".voice", 0.5, 0.746, 0.395],
    [".assembly", 0.5, 0.15, 0.25],
  ] as const
).map(([selector, x, y, size]) => ({ el: element(selector), x, y, size }));

interface Pose {
  x: number;
  y: number;
  size: number;
  facing: number;
  rotation: number;
  decoration: number;
}
interface Stop extends Pose {
  scroll: number;
  forward: number;
  backward: number;
}
let points: Stop[], side: number, center: { x: number; y: number }, ending: number, travel: number;
let depthLayers: { el: HTMLElement; scroll: number }[];
let active = -1,
  flight: { from: Pose; start: number } | null,
  pose: Pose,
  swimFrame = 0;
let progress = 0,
  enabled = true,
  finished = false;
let x = 0,
  y = 0,
  targetX = 0,
  targetY = 0;
let pop = 0,
  show = false,
  delay: number,
  frameId: number | null = null,
  lastTime = 0;
function position(el: HTMLElement) {
  let left = 0,
    top = 0;
  for (let node: HTMLElement | null = el; node; node = node.offsetParent as HTMLElement | null) {
    left += node.offsetLeft;
    top += node === stage ? 0 : node.offsetTop;
  }
  return { left, top };
}
function measure() {
  ending = finale.offsetTop;
  travel = Math.max(1, document.documentElement.scrollHeight - innerHeight - ending);
  side = assembly.offsetWidth;
  const base = position(assembly);
  center = { x: base.left + side / 2, y: base.top + side / 2 - ending };
  points = stops.map(({ el, x, y, size }, index) => {
    const w = el.offsetWidth;
    const { top, left } = position(el);
    const scroll = el === assembly ? ending : el.closest("section")!.offsetTop;
    const facing = !mobile.matches && index % 2 === 1 ? -1 : 1;
    return {
      x: left + x * w,
      y: top + y * w,
      size: size * w,
      scroll,
      // Start as the shrimp approaches the edge of the viewport.
      forward:
        scroll +
        Math.max(
          0.22 * innerHeight,
          Math.min(0.46 * innerHeight, top + y * w - scroll - 0.17 * innerHeight),
        ),
      backward:
        scroll -
        Math.max(
          0.22 * innerHeight,
          Math.min(0.46 * innerHeight, scroll + 0.83 * innerHeight - top - y * w),
        ),
      facing,
      rotation: mobile.matches && index > 0 ? 16 : 0,
      decoration: index === 0 ? 1 : 0,
    };
  });
  depthLayers = layers.map((el) => ({ el, scroll: points[el.closest(".stack") ? 2 : 1].scroll }));
  traveler.style.width = points[0].size + "px";
  traveler.style.height = points[0].size + "px";
  document.querySelectorAll(".resting").forEach((el) => el.remove());
  if (reduced.matches) {
    for (const [index, stop] of stops.entries()) {
      if (index === 0) continue;
      const icon = document.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.setAttribute("class", "resting");
      icon.setAttribute("aria-hidden", "true");
      icon.innerHTML = '<use href="#mark"/>';
      icon.style.cssText =
        "left:" +
        stop.x * 100 +
        "%;top:" +
        stop.y * 100 +
        "%;width:" +
        stop.size * 100 +
        "%;height:" +
        stop.size * 100 +
        "%";
      icon.style.transform = `translate(-50%, -50%) rotate(${points[index].rotation}deg) scaleX(${points[index].facing})`;
      if (stop.el === assembly) icon.classList.add("fixed-badge");
      stop.el.append(icon);
    }
  }
  cancelAnimationFrame(swimFrame);
  active = -1;
  flight = null;
  update();
}
function place(
  cx: number,
  cy: number,
  width: number,
  rotation: number,
  opacity: number,
  decoration: number,
  facing = 1,
) {
  const scale = width / points[0].size;
  traveler.style.visibility = opacity <= 0 ? "hidden" : "visible";
  traveler.style.opacity = String(opacity);
  traveler.style.transform = `translate3d(${cx}px,${cy}px,0) rotate(${rotation}deg) scale(${scale * facing},${scale}) translate(-50%,-50%)`;
  stars.style.opacity = bubbles.style.opacity = String(decoration);
}

// The scroll position only chooses the destination. Once launched, a swim
// takes the same amount of time even if the page stops moving or reverses.
function swim(now: number) {
  const destination = points[active];
  let bank = 0;
  if (flight) {
    const t = clamp((now - flight.start) / 510);
    const u = ease(t);
    const from = flight.from;
    const arc = Math.sin(t * Math.PI);
    const turn = ease((t - 0.18) / 0.32);
    const radius = mobile.matches ? innerWidth * 0.13 : Math.min(innerWidth * 0.105, 152);
    const size = blend(from.size, destination.size, u);
    const direction = Math.sign(destination.y - from.y);
    pose = {
      x: blend(from.x, destination.x, u),
      y: blend(from.y, destination.y, u),
      size: blend(size, Math.min(radius, size), arc),
      rotation: blend(from.rotation, destination.rotation, u),
      facing: blend(from.facing, destination.facing, turn),
      decoration: blend(from.decoration, destination.decoration, u),
    };
    bank = -direction * pose.facing * arc * 17;
    if (t < 1) swimFrame = requestAnimationFrame(swim);
    else flight = null;
  } else pose = destination;
  const opacity = 1 - ease((progress - 0.218) / 0.045);
  place(
    pose.x,
    pose.y - window.scrollY,
    pose.size,
    pose.rotation + bank,
    opacity,
    pose.decoration,
    pose.facing,
  );
}
// Keep a short dead zone for reversals. The two thresholds can overlap
// because each direction starts from a different perch.
let lowest: number, highest: number;
function selectStop(scroll: number) {
  let index = active;
  if (active < 0) {
    index = points.findLastIndex((point) => scroll >= point.scroll - innerHeight * 0.5);
  } else {
    lowest = Math.min(lowest, scroll);
    highest = Math.max(highest, scroll);
    const buffer = 0.14 * innerHeight;
    if (scroll >= points[index].forward && scroll - lowest >= buffer) {
      while (index < points.length - 1 && scroll >= points[index].forward) index++;
    } else if (scroll <= points[index].backward && highest - scroll >= buffer) {
      while (index > 0 && scroll <= points[index].backward) index--;
    }
  }
  if (reduced.matches) index = 0;
  if (index !== active) {
    lowest = highest = scroll;
    cancelAnimationFrame(swimFrame);
    flight =
      active < 0 || reduced.matches || Math.abs(index - active) > 1
        ? null
        : { from: { ...pose }, start: performance.now() };
    active = index;
    swim(performance.now());
  } else if (!flight) swim(performance.now());
  core.style.setProperty("--waiting", reduced.matches || active === 1 ? "0" : "1");
  badge.style.setProperty("--waiting", reduced.matches || active === 4 ? "0" : "1");
}
const snapAt = 0.7;
function render() {
  const p = progress;
  const t = ease((p - 0.27) / (snapAt - 0.27));
  const splash = ease((p - 0.212) / 0.052) * (1 - ease((p - 0.61) / 0.11));
  drawDevice(canvas, {
    t,
    enabled,
    mark,
    splash,
    widgetOpacity: 1 - ease((p - 0.092) / 0.055) + ease((p - 0.669) / 0.053),
    overlay: pop,
    yaw: 0.14 * x,
    pitchOffset: 0.1 * y,
  });
}
function animate(now: number) {
  frameId = null;
  const delta = Math.min(48, now - lastTime);
  lastTime = now;
  const step = (v: number, target: number) =>
    Math.abs(target - v) < 0.002 ? target : blend(v, target, 1 - Math.exp(-delta / 95));
  x = step(x, targetX);
  y = step(y, targetY);
  pop = step(pop, Number(show));
  render();
  if (x !== targetX || y !== targetY || pop !== Number(show)) queue();
}
function queue() {
  if (!frameId) {
    frameId = requestAnimationFrame(animate);
  }
}
function overlay(on: boolean) {
  clearTimeout(delay);
  show = on;
  canvas.setAttribute("aria-pressed", String(on));
  if (reduced.matches) {
    pop = Number(on);
    render();
  } else queue();
}
function finish(ready: boolean) {
  if (finished === ready) return;
  finished = ready;
  assembly.classList.toggle("ready", ready);
  canvas.tabIndex = ready ? 0 : -1;
  canvas.setAttribute("role", ready ? "button" : "img");
  if (ready) {
    canvas.setAttribute("aria-label", "Toggle the shrimp’s reply");
    canvas.setAttribute("aria-pressed", "false");
    delay = window.setTimeout(() => overlay(true), reduced.matches ? 0 : 480);
  } else {
    clearTimeout(delay);
    pop = 0;
    show = false;
    canvas.removeAttribute("aria-pressed");
    canvas.setAttribute(
      "aria-label",
      enabled ? "Commute. Leave in 8 minutes for the 08:32 train." : "Commute paused.",
    );
  }
}
function update() {
  const scroll = Math.max(0, window.scrollY);
  const raw = clamp((scroll - ending) / travel);
  const p = reduced.matches ? (raw < 0.3 ? 0 : raw < 0.74 ? 0.74 : 1) : raw;
  const previous = progress;
  progress = p;
  for (const { el, scroll: at } of depthLayers) {
    const distance = Math.max(-1, Math.min(1, (at - scroll) / innerHeight));
    el.style.translate = reduced.matches
      ? "none"
      : "0 " + distance * Number(el.dataset.depth) * side * 0.78 + "px";
  }
  stage.style.setProperty(
    "--rim",
    Math.max(28, Math.min(innerWidth * 0.05, 100)) * (1 - ease(p / 0.1)) + "px",
  );
  const gather = ease((p - 0.025) / 0.19);
  const settle = ease((p - 0.734) / 0.191);
  const out = ease(p / 0.16);
  const arrive = ease((p - 0.87) / 0.12);
  const intoScreen = ease((p - 0.117) / 0.112);
  const width = innerWidth;
  const lift = innerHeight * 0.5;
  const destX = mobile.matches ? center.x : width * 0.265;
  const destY = mobile.matches ? center.y : innerHeight * 0.5;
  const cx = blend(blend(center.x, width * 0.5, gather), destX, settle);
  const cy = blend(blend(center.y, lift, gather), destY, settle);
  // Leave room for the separated screen on narrow phones.
  const peakScale = mobile.matches ? Math.min(1.38, width / side) : 1.16;
  const scale = blend(blend(1, peakScale, gather), mobile.matches ? 1.06 : 1.04, settle);
  assembly.style.transform =
    "translate(" + (cx - center.x) + "px," + (cy - center.y) + "px) scale(" + scale + ")";
  // Re-arm only after the case opens again, so a small scroll reversal
  // at the snap point doesn't interrupt or repeat the pulses.
  if (p >= snapAt) stage.classList.add("landed");
  else if (p < snapAt - 0.05) stage.classList.remove("landed");
  wipe.style.transform = "translateY(" + (1 - ease((p - 0.22) / 0.23)) * 100 + "%)";
  for (const el of [question, schedule]) {
    el.style.opacity = String(1 - out);
    el.style.translate = "0 " + (el === schedule ? 50 : -70) * out + "px";
  }
  badge.style.translate = "0 " + intoScreen * side * 0.35 + "px";
  badge.style.opacity = String(1 - ease((intoScreen - 0.6) / 0.4));
  schedule.inert = out > 0.5;
  intro.style.opacity = String(arrive);
  intro.style.translate = "0 " + (1 - arrive) * 50 + "px";
  intro.inert = arrive < 0.6;
  // The final perch is attached to the case as it moves to centre stage.
  const dock = points.at(-1)!;
  dock.x = cx;
  dock.y = Math.max(scroll, ending) + cy - 0.35 * side * scale * (1 - intoScreen);
  dock.size = side * scale * 0.25;
  dock.rotation = (mobile.matches ? 16 : -6) * (1 - intoScreen);
  selectStop(scroll);
  if (reduced.matches)
    element<SVGSVGElement>(".fixed-badge").style.opacity = String(1 - intoScreen);
  finish(p > 0.975);
  if (p !== previous) render();
}
toggle.onclick = () => {
  enabled = !enabled;
  toggle.setAttribute("aria-checked", String(enabled));
  canvas.setAttribute(
    "aria-label",
    enabled ? "Commute. Leave in 8 minutes for the 08:32 train." : "Commute paused.",
  );
  render();
};
canvas.onclick = () => {
  if (finished) overlay(!show);
};
canvas.onkeydown = (e) => {
  if (finished && (e.key === "Enter" || e.key === " ")) {
    e.preventDefault();
    overlay(!show);
  }
};
addEventListener("pointermove", (e) => {
  if (e.pointerType !== "mouse" || reduced.matches || progress < 0.28) return;
  targetX = (2 * e.clientX) / innerWidth - 1;
  targetY = (2 * e.clientY) / innerHeight - 1;
  queue();
});
document.documentElement.onpointerleave = () => {
  targetX = targetY = 0;
  if (progress > 0.28) queue();
};
addEventListener("scroll", update, { passive: true });
addEventListener("resize", measure);
reduced.addEventListener("change", measure);
document.body.append(traveler);
document.documentElement.classList.add("enhanced");
measure();
render();
document.fonts.ready.then(() => {
  measure();
  render();
});
