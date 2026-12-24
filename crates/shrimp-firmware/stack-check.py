#!/usr/bin/env python3
"""The stacks of a firmware build, checked from its ELF before a board boots it (#283).

    nix develop -c python3 stack-check.py [-v] target/riscv32imac-esp-espidf/release/shrimp-firmware

(-v: each thread's deepest chain too.)

Reads the disassembly (the selected dev shell's objdump): each
function's own frame from its prologue (`addi sp,sp,-N`, or `sub sp,sp,<reg>` for large ones),
or Xtensa's `entry a1,N`, and the direct calls between functions. On Xtensa a long call
loads a function address from a literal pool (`l32r`) before `callx8`. Follow those loads
in a straight line as well as short `call8` instructions. Then checks, and fails (exit 1) when one is broken:

1. `main`'s own frame (`shrimp_firmware::main`, on the main task for as long as the device runs)
   is within MAIN_FRAME.
2. The main task's stack (CONFIG_ESP_MAIN_TASK_STACK_SIZE in sdkconfig.defaults) holds the start
   (STARTUP), `main`'s frame, the deepest chain of direct calls below it, and RESERVE for what
   this cannot see.
3. `main` reaches no elliptic-curve arithmetic by direct calls (the keys, the sign-in, an
   update's signature, the link's handshakes): that runs on a thread of its own (`stack::deep`).
4. Each of our threads' stacks (read from the sources) holds the deepest chain below its start
   plus its reserve (set in THREADS from what the board measured).

What it cannot see: calls through pointers (trait objects, `fmt` and `log`'s formatting, fn
pointers, ESP-IDF callbacks), so RESERVE stands for them; recursion (a cycle counts once); and
paths that never run in practice (it counts the deepest one, which may be on a path that cannot
happen: then it errs on the safe side). Panics and aborts are left out (the device restarts).
The high-water marks on the device (`NUM|stack|…`, the console's `status`) are the measurement;
this is the guard that runs without a board. docs/agents/firmware.md, "Stacks".

It fails closed: a thread of ours whose body it cannot find in the ELF fails the check (unless
it is in OPTIONAL), and so does a thread it finds whose closure no entry in THREADS claims.
`--self-test` checks the checker itself on a small disassembly written here (CI runs it first).
"""

import os
import re
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))

# Budgets (bytes). MAIN_FRAME: 5,920 when #283 set it (10,544 in the image that overflowed).
MAIN_FRAME = 6656
# main_task, app_main, C main, std's lang_start until shrimp_firmware::main (about 290).
STARTUP = 512
# What the call graph cannot see on the main task: formatting and the logger (through trait
# objects), ESP-IDF's callbacks.
RESERVE = 3072
# Our threads: (name, what their closure's name starts with, where its stack size is written, a
# regex for it, the reserve on top of the deepest direct chain). Each reserve is set from the
# board (#283): what the thread used at its high-water mark beyond its chain, times 1.5,
# at least 1,024 (and in 256s).
#   deep: 7,260 used at most (the proof; the keys 6,804) of a 7,600 chain
#   link: 10,052 used (`NUM|link|thread_end|stack_used`) of a 7,632 chain: 2,420 beyond
#   console: 1,812 used of a 2,672 chain; touch: 1,068 of 2,160
#   buttons: 1,308 used of a 1,696 chain (before #283's follow-up this found only its 112 B
#     shim: its `!` body is reached through catch_unwind's pointer, now through
#     `__rust_begin_short_backtrace`)
#   audio: 3,540 used (`NUM|capture|stack`) of a 2,560 chain: 980 beyond
THREADS = [
    ("deep", "shrimp_firmware::stack::deep<", "src/stack.rs", r"pub const DEEP: usize = ([0-9_* ]+);", 1024),
    ("link", "shrimp_firmware::link::start::", "src/board/{board}.rs", r"pub const LINK_STACK: usize = ([0-9_* ]+);", 3840),
    ("console", "shrimp_firmware::console::start::", "src/board/{board}.rs", r"pub const CONSOLE_STACK: usize = ([0-9_* ]+);", 1024),
    ("buttons", "shrimp_firmware::buttons::start::", "src/buttons.rs", r"\.stack_size\(([0-9_* ]+)\)", 1024),
    ("touch", "shrimp_firmware::touch::start::", "src/board/{board}.rs", r"pub const TOUCH_STACK: usize = ([0-9_* ]+);", 1024),
    ("audio", "<shrimp_firmware::audio::Capture>::start::", "src/audio.rs", r"pub const STACK: usize = ([0-9_* ]+);", 1536),
]
# Threads that may be missing from a build (behind a feature): none today, every one is built.
OPTIONAL = set()
# A thread's start, by std's functions around its closure X (any of them is evidence; each
# found is followed and the deepest counts): `<spawn_unchecked<X, R>::{closure#1} as
# FnOnce<()>>::call_once` (its body, called through a pointer), `spawn_unchecked<X, R>::
# {closure#1}` itself, and `__rust_begin_short_backtrace<X, R>`. Names are compared with
# `::<` written `<` (demanglers differ on it).
STARTS = [
    re.compile(r"^<std::thread::(?:\w+::)*spawn_unchecked<(.*) as core::ops::function::FnOnce<\(\)>>::call_once"),
    re.compile(r"^std::thread::(?:\w+::)*spawn_unchecked<(.*)>::\{closure#1\}$"),
    re.compile(r"^std::sys::(?:\w+::)*__rust_begin_short_backtrace<(.*)>$"),
]
# A closure that is ours: then some entry in THREADS must claim it.
OURS = re.compile(r"^<?shrimp_firmware::")

MAIN = "shrimp_firmware::main"
# Elliptic-curve arithmetic, by the crate it is defined in (dropping a key only zeroes it).
DENY = {"curve25519_dalek", "ed25519_dalek", "x25519_dalek", "snow"}
DENY_OK = re.compile(r" as core::ops::drop::Drop>::drop$")
# Paths that end in a restart: not followed.
ENDS = re.compile(
    r"panicking|rust_begin_unwind|backtrace_rs|sys::backtrace::lock|BacktraceLock|alloc_error|"
    r"rust_oom|unwrap_failed|expect_failed|abort|__assert_func"
)

# Xtensa puts literal pools between functions. objdump -d can decode their
# bytes as jumps belonging to the preceding function. Use its ELF size (-t)
# where known, retaining the full disassembly for symbols without a size.
FUNCTION = re.compile(r"^([0-9a-f]{8}) .{6}F\s+\S+\s+([0-9a-f]{8}) ")
HEADER = re.compile(r"^([0-9a-f]+) <(.+)>:$")
# A jump or call to an address objdump names: `jal 42001234 <f>`, `jalr 12(ra) # 42001234 <f>`.
CALL = re.compile(r"\t(?:jal|jalr|call(?:0|4|8|12)?|tail|j)\s.*?([0-9a-f]{8}) <")
ENTRY = re.compile(r"\tentry\s+a1, (0x[0-9a-f]+|[0-9]+)")
LITERAL = re.compile(r"\tl32r\s+(a\d+), .* \(([0-9a-f]{8}) <")
CALLX = re.compile(r"\tcallx(?:0|4|8|12)\s+(a\d+)$")
DEST = re.compile(r"\t\S+\s+(a\d+)(?:,|$)")
ADDI_SP = re.compile(r"\taddi\s+sp,sp,(-\d+)")
LUI = re.compile(r"\tlui\s+(\w+),0x([0-9a-f]+)")
ADDI = re.compile(r"\taddi\s+(\w+),(\w+),(-?\d+)")
LI = re.compile(r"\tli\s+(\w+),(-?\d+)")
SUB_SP = re.compile(r"\t(sub|add)\s+sp,sp,(\w+)")


def signed(v):
    v &= 0xFFFFFFFF
    return v - (1 << 32) if v >= 1 << 31 else v


def parse(dis):
    """Functions by address: their names, frames (from the first 60 instructions) and direct
    calls. By address, not name: two versions of a crate give two functions of the same name."""
    lines = dis.splitlines()
    names, ends = {}, {}
    for line in lines:
        if m := FUNCTION.match(line):
            address, size = m.groups()
            if int(size, 16):
                ends[address] = max(ends.get(address, 0), int(address, 16) + int(size, 16))
        if m := HEADER.match(line):
            names[m.group(1)] = m.group(2)
    frames, calls = {}, {}
    fn, n, regs = None, 0, {}
    for line in lines:
        m = HEADER.match(line)
        if m:
            fn, n, regs = m.group(1), 0, {}
            end = ends.get(fn)
            literals = {}
            frames[fn] = 0
            calls[fn] = set()
            continue
        if fn is None:
            continue
        if end and line[8:9] == ":" and int(line[:8], 16) >= end:
            fn = None
            continue
        m = CALL.search(line)
        g = m.group(1) if m else None
        if literals:
            if x := CALLX.search(line):
                g = literals.get(x.group(1))
                literals.clear()
            elif m or "\tb" in line or "\tret" in line:
                literals.clear()
            elif dst := DEST.search(line):
                literals.pop(dst.group(1), None)
        if lit := LITERAL.search(line):
            literals[lit.group(1)] = lit.group(2)
        if g in names and g != fn and not ENDS.search(names[g]):
            calls[fn].add(g)
        n += 1
        if n > 60:
            continue
        if n == 1 and (m := ENTRY.search(line)):
            frames[fn] = int(m.group(1), 0)
        elif m := ADDI_SP.search(line):
            frames[fn] += -int(m.group(1))
        elif m := LUI.search(line):
            regs[m.group(1)] = int(m.group(2), 16) << 12
        elif (m := ADDI.search(line)) and m.group(2) in regs and m.group(1) != "sp":
            regs[m.group(1)] = signed(regs[m.group(2)] + int(m.group(3)))
        elif m := LI.search(line):
            regs[m.group(1)] = int(m.group(2))
        elif (m := SUB_SP.search(line)) and m.group(2) in regs:
            v = signed(regs[m.group(2)])
            frames[fn] += v if m.group(1) == "sub" else -v
    return names, frames, calls


def deepest(frames, calls):
    """fn -> (bytes, chain): the deepest chain of direct calls from fn, its own frame included."""
    memo, active = {}, set()

    def go(f):
        if f in memo:
            return memo[f]
        if f in active:  # recursion: counted once
            return (0, [])
        active.add(f)
        best = (0, [])
        for g in calls.get(f, ()):
            d = go(g)
            if d[0] > best[0]:
                best = d
        active.discard(f)
        memo[f] = (frames.get(f, 0) + best[0], [f] + best[1])
        return memo[f]

    sys.setrecursionlimit(100000)
    return go


def reaches(calls, root):
    """The functions `root` reaches by direct calls, each with the one it was reached from."""
    seen, todo = {root: None}, [root]
    while todo:
        f = todo.pop()
        for g in calls.get(f, ()):
            if g not in seen:
                seen[g] = f
                todo.append(g)
    return seen


def size_of(expr):
    """`4096` or `12 * 1024`."""
    n = 1
    for part in expr.replace("_", "").split("*"):
        n *= int(part)
    return n


def crate_of(sym):
    """The crate a function is defined in (its self type's, for a method)."""
    return sym.lstrip("<").split("::", 1)[0]


def short(sym, n=90):
    return sym if len(sym) <= n else sym[: n - 1] + "…"


def started(name):
    """The closure a thread-start function of std's runs (None: it is not one)."""
    name = name.replace("::<", "<")
    for rx in STARTS:
        if m := rx.match(name):
            return m.group(1)
    return None


def check(dis, source, stack, verbose=False):
    """(lines to print, failures) for a disassembly, `source(path)` giving a source file's text
    and the main task's stack size."""
    names, frames, calls = parse(dis)
    depth = deepest(frames, calls)
    out, fails = [], []

    mains = [f for f in calls if names[f] == MAIN]
    if len(mains) != 1:
        return out, [f"{MAIN} not found once ({len(mains)})"]
    root = mains[0]
    own = frames[root]
    below, chain = max((depth(g) for g in calls[root]), default=(0, []), key=lambda d: d[0])
    total = STARTUP + own + below
    out.append(f"main task: stack {stack} B")
    out.append(f"  main's own frame {own} B (budget {MAIN_FRAME})")
    out.append(f"  deepest direct chain below main {below} B:")
    for f in chain:
        if frames.get(f, 0) >= 128:
            out.append(f"    {frames[f]:5d}  {short(names[f])}")
    out.append(f"  start {STARTUP} + main {own} + chain {below} = {total} B; left for what this "
               f"cannot see {stack - total} B (needs {RESERVE})")
    if not own:
        fails.append("main's stack frame was not recognized")
    if own > MAIN_FRAME:
        fails.append(f"main's own frame is {own} B, over its budget of {MAIN_FRAME} B")
    if total + RESERVE > stack:
        fails.append(f"the main task needs {total} B + {RESERVE} B reserve, over its {stack} B")

    via = reaches(calls, root)
    for f in via:
        if crate_of(names[f]) in DENY and not DENY_OK.search(names[f]):
            path, x = [], f
            while x:
                path.append(short(names[x]))
                x = via[x]
            fails.append("main reaches elliptic-curve arithmetic: " + " < ".join(path[:6]))
            break

    starts = {f: c for f in calls if (c := started(names[f])) is not None}
    claimed = set()
    for name, sym, src, rx, reserve in THREADS:
        text = source(src)
        m = re.search(rx, text) if text is not None else None
        if not m:
            fails.append(f"thread {name}: its stack size is not found in {src}")
            continue
        size = size_of(m.group(1))
        bodies = [f for f, c in starts.items() if c.startswith(sym)]
        claimed.update(bodies)
        if not bodies:
            line = f"thread {name}: stack {size} B, body not found"
            if name in OPTIONAL:
                out.append(line + " (optional: not built in)")
            else:
                fails.append(line + " (renamed or moved? update THREADS)")
            continue
        need, chain = max((depth(b) for b in bodies), key=lambda d: d[0])
        out.append(f"thread {name}: stack {size} B, deepest direct chain {need} B (+{reserve}), "
                   f"{len(bodies)} start(s) found")
        if verbose:
            for f in chain:
                if frames.get(f, 0) >= 128:
                    out.append(f"    {frames[f]:5d}  {short(names[f])}")
        if need + reserve > size:
            fails.append(f"thread {name} needs {need} B + {reserve} B, over its {size} B")
    for f, c in sorted(starts.items()):
        if f not in claimed and OURS.match(c):
            fails.append(f"a thread of ours that THREADS does not list: {short(c)}")
    return out, fails


def fixture(threads, main_calls="42000100", extra=""):
    """A small disassembly in objdump's form: main, a deep chain, the threads named."""
    fn = lambda a, n, body: f"\n{a} <{n}>:\n" + "".join(f"{a}:\t{i}\n" for i in body)
    dis = fn("42000000", MAIN, ["addi\tsp,sp,-2048", f"jal\t{main_calls} <x>"])
    # Two functions of the same name at two addresses (two versions of one crate): one small,
    # one large (lui/addi/sub prologue).
    dis += fn("42000100", "dup::f", ["addi\tsp,sp,-16", "jal\t42000200 <dup::f>"])
    dis += fn("42000200", "dup::f", ["lui\tt0,0x1", "addi\tt0,t0,-96", "sub\tsp,sp,t0", "ret"])
    dis += fn("42000300", "curve25519_dalek::field::mul", ["addi\tsp,sp,-64", "ret"])
    for i, (prefix, frame) in enumerate(threads):
        a = f"{0x42001000 + i * 0x100:08x}"
        b = f"{0x42001000 + i * 0x100 + 0x80:08x}"
        dis += fn(a, f"<std::thread::lifecycle::spawn_unchecked<{prefix}{{closure#0}}, ()>"
                     f"::{{closure#1}} as core::ops::function::FnOnce<()>>::call_once::{{shim:vtable#0}}",
                  ["addi\tsp,sp,-32", f"jal\t{b} <x>"])
        dis += fn(b, f"std::sys::backtrace::__rust_begin_short_backtrace::<{prefix}{{closure#0}}, ()>",
                  [f"addi\tsp,sp,-{frame}", "ret"])
    return dis + extra


def self_test():
    """The checker on fixtures: frames, calls by address, thread starts, failing closed."""
    sizes = {}
    for _, _, src, rx, _ in THREADS:
        sizes[src] = sizes.get(src, "") + re.sub(r"\(\[0-9_\* \]\+\)", "8192", rx).replace("\\", "") + "\n"
    # Each thread's source, as the line its regex finds, with a stack of 8192.
    source = lambda src: sizes.get(src)
    ok = [(sym, 1000) for _, sym, _, _, _ in THREADS]
    problems = []

    def expect(what, dis, want_fails, stack=16384):
        out, fails = check(dis, source, stack)
        missing = [w for w in want_fails if not any(w in f for f in fails)]
        extra = fails if not want_fails else []
        if missing or extra:
            problems.append(f"{what}: wanted {want_fails}, got {fails}")
        return out

    out = expect("a good build", fixture(ok), [])
    if "  deepest direct chain below main 4016 B:" not in out:
        problems.append(f"frames or calls by address: {out[:3]}")
    expect("main's frame over budget", fixture(ok).replace("sp,sp,-2048", f"sp,sp,-{MAIN_FRAME + 16}"),
           ["main's own frame"])
    expect("main reaching the curve", fixture(ok, main_calls="42000300"), ["elliptic-curve"])
    expect("a missing thread", fixture(ok[1:]), [f"thread {THREADS[0][0]}: stack 8192 B, body not found"])
    expect("a thread nobody lists", fixture(ok + [("shrimp_firmware::new_thing::start::", 64)]),
           ["THREADS does not list: shrimp_firmware::new_thing::start::"])
    expect("a thread over its stack", fixture([(s, 8000 if i == 0 else f) for i, (s, f) in enumerate(ok)]),
           [f"thread {THREADS[0][0]} needs"])
    expect("the main task over its stack", fixture(ok), ["the main task needs"], stack=4096)
    out, fails = check(fixture(ok), lambda src: None if src == THREADS[1][2] else source(src), 16384)
    if not any(f"{THREADS[1][2]}" in f for f in fails):
        problems.append(f"a stack size not in its source: got {fails}")
    xtensa = """42000000 l     F .flash.text\t00000016 caller
42000000 <caller>:
42000000:\tentry\ta1, 0x500
42000003:\tcall8\t42000100 <callee>
42000006:\tl32r\ta8, 41fffffc <pool> (42000200 <far>)
42000009:\tmov.n\ta11, a7
4200000b:\tcallx8\ta8
4200000e:\tl32r\ta8, 41fffff8 <pool> (42000300 <other>)
42000011:\tmov.n\ta8, a7
42000013:\tcallx8\ta8
42000016:\tj\t42000300 <other>
42000100 <callee>:
42000100:\tentry\ta1, 48
42000200 <far>:
42000200:\tentry\ta1, 32
42000300 <other>:
42000300:\tentry\ta1, 32
"""
    _, frames, calls = parse(xtensa)
    if frames["42000000"] != 1280 or frames["42000100"] != 48 or calls["42000000"] != {"42000100", "42000200"}:
        problems.append(f"Xtensa frame or calls: {frames}, {calls}")
    if problems:
        for p in problems:
            print(f"stack-check self-test: FAIL: {p}")
        sys.exit(1)
    print("stack-check self-test: ok")


def main():
    if "--self-test" in sys.argv:
        return self_test()
    verbose = "-v" in sys.argv
    args = [a for a in sys.argv[1:] if not a.startswith("-")]
    target = os.environ.get("CARGO_BUILD_TARGET", "riscv32imac-esp-espidf")
    s3 = target == "xtensa-esp32s3-espidf"
    chip = "esp32s3" if s3 else "esp32c6"
    objdump = "xtensa-esp32s3-elf-objdump" if s3 else "riscv32-esp-elf-objdump"
    elf = args[0] if args else os.path.join(
        HERE, os.environ.get("CARGO_TARGET_DIR", "target"), target, "release/shrimp-firmware"
    )
    dis = subprocess.run(
        [objdump, "-dt" if s3 else "-d", "-C", "--no-show-raw-insn", elf],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    sdk = open(os.path.join(HERE, "sdkconfig.defaults")).read()
    sdk += open(os.path.join(HERE, "sdkconfig.defaults." + chip)).read()
    stack = int(re.findall(r"^CONFIG_ESP_MAIN_TASK_STACK_SIZE=(\d+)$", sdk, re.M)[-1])

    def source(src):
        try:
            return open(os.path.join(HERE, src.format(board=chip.removeprefix("esp32")))).read()
        except OSError:
            return None

    out, fails = check(dis, source, stack, verbose)
    for line in out:
        print(line)
    for f in fails:
        print(f"stack-check: FAIL: {f}")
    if fails:
        sys.exit(1)
    print("stack-check: ok")


if __name__ == "__main__":
    main()
