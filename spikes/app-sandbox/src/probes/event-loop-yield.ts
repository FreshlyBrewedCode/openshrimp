for (const kind of ["immediate", "timeout0"]) {
  const y = () =>
    new Promise<void>((r) => (kind === "immediate" ? setImmediate(r) : setTimeout(r, 0)));
  let fired = 0;
  const t = performance.now();
  const timer = setTimeout(() => (fired = performance.now() - t), 1);
  const spin = async () => {
    for (let i = 0; i < 20; i++) {
      await y();
      const s = performance.now();
      while (performance.now() - s < 5) {}
    }
  };
  await Promise.all([spin(), spin()]);
  clearTimeout(timer);
  let n = 0;
  const t2 = performance.now();
  while (n < 1000) {
    await y();
    n++;
  }
  console.log(
    kind,
    "1 ms timer fired after",
    fired.toFixed(1),
    "ms of 200 ms spinning; one yield costs",
    ((performance.now() - t2) / 1000).toFixed(3),
    "ms",
  );
}
