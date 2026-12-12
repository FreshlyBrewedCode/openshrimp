// Orthographic projection. Each drawing plane shares the same rotation, so the
// sides, controls and screen stay joined as the case turns and comes apart.
interface DeviceFrame {
  t: number;
  enabled: boolean;
  yaw: number;
  pitchOffset: number;
  splash: number;
  widgetOpacity: number;
  overlay: number;
  mark: { shell: Path2D; feelers: Path2D };
}
export function drawDevice(
  canvas: HTMLCanvasElement,
  { t, enabled, yaw, pitchOffset, splash, widgetOpacity, overlay, mark }: DeviceFrame,
) {
  const ctx = canvas.getContext("2d")!;
  const ink = "#0a0908",
    paper = "#f4efe8",
    orange = "#ff6a3d";

  const turn = t * (0.49 + yaw) + 0.54 * Math.sin(t * Math.PI);
  const pitch = -t * (0.29 + pitchOffset) - 0.18 * Math.sin(t * Math.PI);
  const a = Math.cos(turn),
    b = Math.sin(turn),
    c = Math.cos(pitch),
    d = Math.sin(pitch);
  const spread = 108 * Math.sin(Math.PI * t);
  const depth = 144 + spread;
  const scale = 1 - 0.16 * Math.sin(Math.PI * t);
  ctx.resetTransform();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.scale(2 * scale, 2 * scale);
  ctx.translate(280 / scale - (b * (depth - 12)) / 2, 280 / scale + (d * a * depth) / 2);
  ctx.rotate(0.16 * t);
  const screenMatrix = ctx.getTransform();
  let base = screenMatrix;
  // Project the plane's local axes at its offset from the case centre.
  function plane(offset: number, side: "front" | "bottom" | "right" = "front") {
    ctx.setTransform(base);
    if (side === "bottom") ctx.transform(a, b * d, b, -a * d, 0, c * offset);
    else if (side === "right") ctx.transform(b, -a * d, 0, c, a * offset, b * d * offset);
    else ctx.transform(a, b * d, 0, c, b * offset, -d * a * offset);
  }
  function box(
    x: number,
    y: number,
    w: number,
    h: number,
    r: number | number[],
    fill: string,
    stroke?: string | null,
    width = 2,
  ) {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.strokeStyle = stroke;
      ctx.lineWidth = width;
      ctx.stroke();
    }
  }
  function label(text: string, x: number, y: number, size: number, weight = 700, color = paper) {
    ctx.fillStyle = color;
    ctx.font = weight + " " + size + "px Space, sans-serif";
    ctx.letterSpacing = -size * (weight === 700 ? 0.055 : 0.025) + "px";
    ctx.fillText(text, x, y);
  }
  // Sweep a rounded enclosure along its depth, in two halves around the board.
  function shell(from: number, to: number) {
    const material = ctx.createLinearGradient(-110, -190, 40, 204);
    material.addColorStop(0, "#fcfbfa");
    material.addColorStop(0.58, "#e7e5e3");
    material.addColorStop(1, "#cecbc9");
    // The projected silhouette is the convex hull of two offset rectangles.
    // A round join gives all six visible corners the moulded case radius.
    plane(to);
    const dx = (b * (from - to)) / a,
      dy = (-d * (from - to)) / (a * c);
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(-134, -134);
    ctx.lineTo(134, -134);
    ctx.lineTo(134 + dx, -134 + dy);
    ctx.lineTo(134 + dx, 134 + dy);
    ctx.lineTo(-134 + dx, 134 + dy);
    ctx.lineTo(-134, 134);
    ctx.closePath();
    ctx.lineJoin = "round";
    ctx.strokeStyle = to === 0 ? "#c2bfbb" : ink;
    ctx.lineWidth = 114;
    ctx.stroke();
    ctx.fillStyle = material;
    ctx.fill();
    ctx.lineWidth = 110;
    ctx.strokeStyle = material;
    ctx.stroke();
    ctx.restore();
  }
  if (t > 0) {
    const grow = Math.min(1, t / 0.48);
    const open = grow * grow * (3 - 2 * grow);
    ctx.scale(0.68 + 0.32 * open, 0.3 + 0.7 * open);
    base = ctx.getTransform();
    shell(depth, depth - 106);
    plane(depth - 106);
    box(-189, -189, 378, 378, 55, "#a6a4a3", "#b6b3b0", 2);
    box(-177, -177, 354, 354, 47, "#413e3b", "#eeeeec", 4);
    // The shallow speaker slots and screw recesses belong to the rear half.
    plane(189, "right");
    for (let i = 0; i < 5; i++) {
      box(depth - 79, -33 + i * 15, 44, 8, 4, "#a19f9e", "#fafafa", 2);
      box(depth - 76, -32 + i * 15, 38, 3, 1, "#777473");
    }
    for (const y of [-127, 127]) box(depth - 40, y, 12, 10, 5, "#a5a2a1", "#f7f6f5", 1.5);
    plane(189, "bottom");
    box(-37, depth - 80, 74, 24, 12, "#555250", "#fffcf8", 3);
    box(-32, depth - 77, 64, 16, 8, ink);
    box(-23, depth - 71, 46, 5, 2, "#bdb9b6");
    shell(36, 0);
    plane(0);
    box(-189, -189, 378, 378, 55, "#fff", "#dad8d6", 2);
    box(-182, -182, 364, 364, 50, "#343332");
    plane(-5 - spread * 0.45);
    box(-181, -181, 362, 362, 49, "#0e0e0e", "#383636", 2);
    box(-161, -161, 322, 322, 56, "#020202");
  }
  base = screenMatrix;
  plane(-8 - spread);
  ctx.globalAlpha = 1;
  const w = 400 - 88 * t,
    h = 196 + 116 * t;
  box(-w / 2, -h / 2, w, h, 34 + 27 * t, "#000", spread > 0.1 ? "#373432" : null, 2);
  ctx.save();
  ctx.clip();
  ctx.globalAlpha = widgetOpacity;
  ctx.translate(-w / 2 + 32, -h / 2 + 30);
  ctx.scale(1 - 0.14 * t, 1 - 0.14 * t);
  // The widget byline, value and detail stay on the same plane throughout.
  ctx.strokeStyle = orange;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(13, 9, 12, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(13, 2);
  ctx.lineTo(13, 10);
  ctx.lineTo(19, 13);
  ctx.stroke();
  label("Commute", 37, 17, 24, 500);
  label("08:14", 274 - 49 * t, 17, 22, 500, "#b4aea6");
  label(enabled ? "Leave in" : "Paused", 0, 70, 42);
  label(enabled ? "8 min" : "—", 0, 138, 76);
  if (t > 0.4) {
    ctx.globalAlpha = widgetOpacity * Math.min(1, (t - 0.4) * 2);
    label("08:32 to Central", 0, 169 + 16 * t, 26, 500, "#b4aea6");
  }
  plane(-8 - spread);
  if (t > 0.65) {
    ctx.globalAlpha = (widgetOpacity * (t - 0.65)) / 0.35;
    ctx.translate(0, h / 2 - 92 * t);
    box(-w / 2, 0, w, 92 * t, [0, 0, 34 + 27 * t, 34 + 27 * t], paper);
    ctx.translate(-125, 30 * t);
    box(0, 0, 28, 27, 5, paper, ink, 3);
    box(0, 7, 28, 3, 1, ink);
    box(6, -4, 3, 8, 1, ink);
    box(19, -4, 3, 8, 1, ink);
    label("Design review", 40, 21, 21, 700, ink);
    label("09:00", 193, 21, 20, 500, ink);
  }
  plane(-8 - spread);
  function shrimp(y: number, size: number) {
    ctx.save();
    ctx.translate(-size / 2, y - size / 2);
    ctx.scale(size / 100, size / 100);
    ctx.fillStyle = orange;
    ctx.fill(mark.shell);
    ctx.lineWidth = 2.5;
    ctx.lineCap = "round";
    ctx.strokeStyle = orange;
    ctx.stroke(mark.feelers);
    ctx.beginPath();
    ctx.arc(23, 37, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = "black";
    ctx.fill();
    ctx.restore();
  }
  if (splash > 0) {
    ctx.globalAlpha = Math.min(1, splash * 1.65);
    shrimp(0, 142 + 40 * t);
  }
  // ShrimpOS voice stage. Dim the original widgets, then rise through the
  // bottom edge of the display with a short reply.
  if (overlay > 0) {
    ctx.globalAlpha = 0.82 * overlay;
    box(-156, -156, 312, 312, 0, "black");
    ctx.globalAlpha = 1;
    shrimp(216 - 107 * overlay, 152);
    if (overlay > 0.35) {
      ctx.globalAlpha = 1;
      ctx.translate(0, 42 * (1 - overlay));
      box(-125, -57, 250, 81, 23, paper, ink, 4);
      ctx.fillStyle = paper;
      ctx.beginPath();
      ctx.moveTo(-14, 21);
      ctx.lineTo(0, 38);
      ctx.lineTo(14, 21);
      ctx.fill();
      ctx.textAlign = "center";
      label(enabled ? "You’re all set!" : "Paused.", 0, -7, 31, 700, ink);
    }
  }
  ctx.restore();
  ctx.globalAlpha = 1;
}
