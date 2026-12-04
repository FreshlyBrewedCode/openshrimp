import { useMemo } from "react";
import { encode } from "uqr";

/** A QR code as crisp modules (no border; the caller adds a quiet zone if it needs one). */
export function Qr({ data, size, color }: { data: string; size: number; color: string }) {
  const { n, d } = useMemo(() => {
    const qr = encode(data, { border: 0 });
    let path = "";
    qr.data.forEach((row, y) => {
      let x = 0;
      while (x < row.length) {
        if (!row[x]) {
          x++;
          continue;
        }
        let end = x;
        while (end < row.length && row[end]) end++;
        path += `M${x} ${y}h${end - x}v1h-${end - x}z`;
        x = end;
      }
    });
    return { n: qr.size, d: path };
  }, [data]);
  return (
    <svg
      viewBox={`0 0 ${n} ${n}`}
      width={size}
      height={size}
      shapeRendering="crispEdges"
      aria-hidden="true"
    >
      <path d={d} fill={color} />
    </svg>
  );
}

export function qrModules(data: string): number {
  return encode(data, { border: 0 }).size;
}
