#!/usr/bin/env python3
"""The stacks of a firmware build, checked from its ELF before a board boots it (#283).

    nix develop -c python3 stack-check.py [-v] target/riscv32imac-esp-espidf/release/shrimp-firmware

(-v: each thread's deepest chain too.)

Reads the disassembly (`riscv32-esp-elf-objdump`, from this directory's dev shell): each
function's own frame from its prologue (`addi sp,sp,-N`, or `sub sp,sp,<reg>` for large ones),
and the direct calls between functions. Then checks, and fails (exit 1) when one is broken:

1. `main`'s own frame (`shrimp_firmware::main`, on the main task for as long as the device runs)
   is within MAIN_FRAME.
2. The main task's stack (CONFIG_ESP_MAIN_TASK_STACK_SIZE in sdkconfig.defaults) holds the start
   (STARTUP), `main`'s frame, the deepest chain of direct calls below it, and RESERVE for what
   this cannot see.
3. `main` reaches no elliptic-curve arithmetic by direct calls (the keys, the sign-in, an
   update's signature, the link's handshakes): that runs on a thread of its own (`stack::deep`).
4. Each of our threads' stacks (read from the sources) holds the deepest chain below its body
   plus THREAD_RESERVE.

What it cannot see: calls through pointers (trait objects, `fmt` and `log`'s formatting, fn
pointers, ESP-IDF callbacks), so RESERVE stands for them; recursion (a cycle counts once); and
paths that never run in practice (it counts the deepest one, which may be on a path that cannot
happen: then it errs on the safe side). Panics and aborts are left out (the device restarts).
The high-water marks on the device (`NUM|stack|…`, the console's `status`) are the measurement;
this is the guard that runs without a board. docs/agents/firmware.md, "Stacks".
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
THREAD_RESERVE = 1024

# Our threads: (name, what their body's name starts with, where its stack size is written, a
# regex for it).
THREADS = [
    ("deep", "shrimp_firmware::stack::deep<", "src/stack.rs", r"pub const DEEP: usize = ([0-9_* ]+);"),
    ("link", "shrimp_firmware::link::start::", "src/link.rs", r"pub const STACK: usize = ([0-9_* ]+);"),
    ("console", "shrimp_firmware::console::start::", "src/console.rs", r"\.stack_size\(([0-9_* ]+)\)"),
    ("buttons", "shrimp_firmware::buttons::start::", "src/buttons.rs", r"\.stack_size\(([0-9_* ]+)\)"),
    ("touch", "shrimp_firmware::touch::start::", "src/touch.rs", r"const STACK: usize = ([0-9_* ]+);"),
    ("audio", "<shrimp_firmware::audio::Capture>::start::", "src/audio.rs", r"pub const STACK: usize = ([0-9_* ]+);"),
]
# A thread's body: std's start of it, called through a pointer.
BODY = re.compile(r"^<std::thread::lifecycle::spawn_unchecked<(.*) as core::ops::function::FnOnce<\(\)>>::call_once")

MAIN = "shrimp_firmware::main"
# Elliptic-curve arithmetic, by the crate it is defined in (dropping a key only zeroes it).
DENY = {"curve25519_dalek", "ed25519_dalek", "x25519_dalek", "snow"}
DENY_OK = re.compile(r" as core::ops::drop::Drop>::drop$")
# Paths that end in a restart: not followed.
ENDS = re.compile(
    r"panicking|rust_begin_unwind|backtrace_rs|sys::backtrace::lock|BacktraceLock|alloc_error|"
    r"rust_oom|unwrap_failed|expect_failed|abort|__assert_func"
)

HEADER = re.compile(r"^([0-9a-f]+) <(.+)>:$")
# A jump or call to an address objdump names: `jal 42001234 <f>`, `jalr 12(ra) # 42001234 <f>`.
CALL = re.compile(r"\t(?:jal|jalr|call|tail|j)\s.*?([0-9a-f]{8}) <")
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
    names = {}
    for line in lines:
        if m := HEADER.match(line):
            names[m.group(1)] = m.group(2)
    frames, calls = {}, {}
    fn, n, regs = None, 0, {}
    for line in lines:
        m = HEADER.match(line)
        if m:
            fn, n, regs = m.group(1), 0, {}
            frames[fn] = 0
            calls[fn] = set()
            continue
        if fn is None:
            continue
        m = CALL.search(line)
        g = m.group(1) if m else None
        if g in names and g != fn and not ENDS.search(names[g]):
            calls[fn].add(g)
        n += 1
        if n > 60:
            continue
        if m := ADDI_SP.search(line):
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


def main():
    verbose = "-v" in sys.argv
    args = [a for a in sys.argv[1:] if a != "-v"]
    elf = args[0] if args else os.path.join(
        HERE, "target/riscv32imac-esp-espidf/release/shrimp-firmware"
    )
    dis = subprocess.run(
        ["riscv32-esp-elf-objdump", "-d", "-C", "--no-show-raw-insn", elf],
        check=True,
        capture_output=True,
        text=True,
    ).stdout
    names, frames, calls = parse(dis)
    depth = deepest(frames, calls)
    fails = []

    mains = [f for f in calls if names[f] == MAIN]
    if len(mains) != 1:
        sys.exit(f"stack-check: shrimp_firmware::main not found once in {elf} ({len(mains)})")
    root = mains[0]
    sdk = open(os.path.join(HERE, "sdkconfig.defaults")).read()
    stack = int(re.search(r"^CONFIG_ESP_MAIN_TASK_STACK_SIZE=(\d+)$", sdk, re.M).group(1))
    own = frames[root]
    below, chain = max((depth(g) for g in calls[root]), default=(0, []), key=lambda d: d[0])
    total = STARTUP + own + below
    print(f"main task: stack {stack} B")
    print(f"  main's own frame {own} B (budget {MAIN_FRAME})")
    print(f"  deepest direct chain below main {below} B:")
    for f in chain:
        if frames.get(f, 0) >= 128:
            print(f"    {frames[f]:5d}  {short(names[f])}")
    print(f"  start {STARTUP} + main {own} + chain {below} = {total} B; left for what this "
          f"cannot see {stack - total} B (needs {RESERVE})")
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

    for name, sym, src, rx in THREADS:
        text = open(os.path.join(HERE, src)).read()
        m = re.search(rx, text)
        if not m:
            fails.append(f"thread {name}: its stack size is not found in {src}")
            continue
        size = size_of(m.group(1))
        bodies = [f for f in calls if (b := BODY.match(names[f])) and b.group(1).startswith(sym)]
        if not bodies:
            print(f"thread {name}: stack {size} B, body not found (not built in?)")
            continue
        need, chain = max((depth(b) for b in bodies), key=lambda d: d[0])
        print(f"thread {name}: stack {size} B, deepest direct chain {need} B (+{THREAD_RESERVE})")
        if verbose:
            for f in chain:
                if frames.get(f, 0) >= 128:
                    print(f"    {frames[f]:5d}  {short(names[f])}")
        if need + THREAD_RESERVE > size:
            fails.append(f"thread {name} needs {need} B + {THREAD_RESERVE} B, over its {size} B")

    for f in fails:
        print(f"stack-check: FAIL: {f}")
    if fails:
        sys.exit(1)
    print("stack-check: ok")


if __name__ == "__main__":
    main()
