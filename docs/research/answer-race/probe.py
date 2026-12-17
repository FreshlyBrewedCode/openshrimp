"""Interactive Claude Code with a synthetic Messages API and hook responder."""

import json
import os
import pty
import select
import shlex
import socket
import subprocess
import sys
import tempfile
import termios
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import pyte

LOOPBACK = socket.gethostbyname("localhost")
BASE = f"http://{LOOPBACK}:7975"
HERE = Path(__file__).resolve()
KEY = "synthetic-only"
ONE = "Which fruit?"
TWO = "Which sides?"
CMD = "printf marker >> proof.txt"


def question(text, *labels):
    return dict(
        question=text,
        header=text.split()[1][:-1],
        multiSelect=text == TWO,
        options=[dict(label=x, description="Choose " + x) for x in labels],
    )


def hook():
    data = json.load(sys.stdin)
    req = urllib.request.Request(BASE + "/hook", data=json.dumps(data).encode())
    with urllib.request.urlopen(req, timeout=30) as reply:
        print(reply.read().decode())


def environment(root):
    env = dict(
        ENABLE_TOOL_SEARCH="false",
        PATH=os.environ["PATH"],
        PYTHONPATH=os.environ["PYTHONPATH"],
        SHELL="/run/current-system/sw/bin/bash",
        TERM="xterm-256color",
        LANG="C.UTF-8",
        USER="tester",
        ANTHROPIC_BASE_URL=BASE,
        ANTHROPIC_API_KEY=KEY,
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1",
        DISABLE_AUTOUPDATER="1",
        CLAUDE_CODE_DISABLE_BACKGROUND_TASKS="1",
        CLAUDE_CODE_DISABLE_TERMINAL_TITLE="1",
    )
    for key in [
        "HOME",
        "CLAUDE_CONFIG_DIR",
        "OPENSHRIMP_CONFIG_DIR",
        "OPENSHRIMP_DATA_DIR",
        "OPENSHRIMP_STATE_DIR",
    ]:
        path = root / key
        path.mkdir()
        env[key] = str(path)
    return env


def configure(env, project, timeout):
    command = shlex.join([sys.executable, "-B", str(HERE), "hook"])
    hooks = {
        event: [dict(hooks=[dict(type="command", command=command, timeout=timeout)])]
        for event in [
            "PreToolUse",
            "PermissionRequest",
            "PostToolUse",
            "PostToolUseFailure",
            "Stop",
            "Notification",
            "Interrupt",
        ]
    }
    settings = project.parent / "settings.json"
    settings.write_text(json.dumps(dict(hooks=hooks)))
    config = dict(
        hasCompletedOnboarding=True,
        theme="dark",
        lastOnboardingVersion="2.1.346",
        customApiKeyResponses=dict(approved=[KEY[-20:]], rejected=[]),
        projects={str(project): dict(hasTrustDialogAccepted=True)},
    )
    (Path(env["CLAUDE_CONFIG_DIR"]) / ".claude.json").write_text(json.dumps(config))
    return [
        "--settings",
        str(settings),
        "--setting-sources",
        "project",
        "--strict-mcp-config",
        "--model",
        "haiku",
        "--permission-mode",
        "default",
    ]


class Server(ThreadingHTTPServer):
    def __init__(self):
        super().__init__((LOOPBACK, 7975), Handler)
        self.thread = threading.Thread(target=self.serve_forever, daemon=True)
        self.thread.start()


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def send(self, body, mime="application/json"):
        payload = (body if isinstance(body, str) else json.dumps(body)).encode()
        self.send_response(200)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        try:
            self.wfile.write(payload)
        except BrokenPipeError:
            pass

    def do_POST(self):
        run = self.server.run
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == "/hook":
            reply = run.respond(data)
            if reply:
                run.connected = not select.select([self.connection], [], [], 0)[0]
                run.offered.set()
            self.send(reply)
            return
        if not self.path.startswith("/v1/messages") or self.headers.get("x-api-key") != KEY:
            self.send_error(404)
            return
        blocks = [
            block
            for msg in data["messages"]
            if isinstance(msg["content"], list)
            for block in msg["content"]
        ]
        result = [b for b in blocks if b.get("tool_use_id") == "toolu_synthetic"]
        tool = run.name in {t.get("name") for t in data.get("tools", [])}
        if result:
            run.results += result
        if tool and not result:
            block = dict(type="tool_use", id="toolu_synthetic", name=run.name, input=run.args)
            stop = "tool_use"
        else:
            block = dict(type="text", text="Finished.")
            stop = "end_turn"
        msg = dict(
            id="msg_synthetic",
            type="message",
            role="assistant",
            model=data["model"],
            content=[],
            stop_reason=None,
            stop_sequence=None,
            usage=dict(input_tokens=12, output_tokens=1),
        )
        if not data.get("stream"):
            self.send(dict(msg, content=[block], stop_reason=stop))
            return
        if tool and not result:
            start = dict(block, input={})
            delta = dict(type="input_json_delta", partial_json=json.dumps(run.args))
        else:
            start = dict(block, text="")
            delta = dict(type="text_delta", text=block["text"])
        events = [
            dict(type="message_start", message=msg),
            dict(type="content_block_start", index=0, content_block=start),
            dict(type="content_block_delta", index=0, delta=delta),
            dict(type="content_block_stop", index=0),
            dict(
                type="message_delta",
                delta=dict(stop_reason=stop, stop_sequence=None),
                usage=dict(output_tokens=12),
            ),
            dict(type="message_stop"),
        ]
        self.send(
            "".join(f"event: {e['type']}\ndata: {json.dumps(e)}\n\n" for e in events),
            "text/event-stream",
        )


# Each case gets its own project, config, CLI and one model tool call.
CASES = """
pre pre-text pre-batch pre-bash pre-bash-deny
ask text batch local local-text local-batch draft-text draft-batch race esc timeout idle
bash bash-deny bash-local bash-no bash-race print-bash mcp-local mcp-remote channel-bash
""".split()
SDK_CASES = ["sdk-batch", "sdk-bash"]


class Run:
    def __init__(self, mode):
        self.mode = mode
        self.pre = mode.startswith("pre")
        self.mcp = mode.startswith("mcp")
        self.channel = mode.startswith("channel")
        self.sdk = mode.startswith("sdk")
        self.bash = "bash" in mode
        self.batch = "batch" in mode
        self.local = "local" in mode or mode == "timeout"
        self.race = "race" in mode
        self.interrupt = mode in ("esc", "bash-no")
        self.deny = mode in ("pre-bash-deny", "bash-deny", "bash-local", "sdk-bash", "bash-race")
        self.name = "Bash" if self.bash else "AskUserQuestion"
        questions = [question(ONE, "Pear", "Plum")]
        if self.batch:
            questions.append(question(TWO, "Rice", "Peas"))
        self.args = dict(command=CMD) if self.bash else dict(questions=questions)
        if self.mcp:
            self.name = "mcp__sample__ask"
            self.args = {}
        self.answers = {ONE: "Peach tart" if "text" in mode or self.sdk else "Plum"}
        if self.batch:
            self.answers[TWO] = "Rice, Peas"
        self.results = []
        self.events = []
        self.post = None
        self.ready = threading.Event()
        self.release = threading.Event()
        self.offered = threading.Event()
        self.screen = pyte.Screen(120, 42)
        self.stream = pyte.ByteStream(self.screen)

    def respond(self, data):
        event = data["hook_event_name"]
        self.events.append(event)
        if event == "PostToolUse":
            self.post = data["tool_response"]
        if event == "Notification":
            self.notification = data.get("notification_type")
        if event == "Interrupt":
            self.reason = data.get("reason")
        if self.mcp or self.channel or event != ("PreToolUse" if self.pre else "PermissionRequest"):
            return {}
        assert data["tool_name"] == self.name
        assert data["tool_input"] == self.args
        assert ("tool_use_id" in data) == self.pre
        self.ready.set()
        if not self.release.wait(15):
            return {}
        behavior = "deny" if self.deny else "allow"
        extra = {}
        if not self.bash:
            extra["updatedInput"] = dict(data["tool_input"], answers=self.answers)
        if event == "PreToolUse":
            return dict(
                hookSpecificOutput=dict(
                    hookEventName=event,
                    permissionDecision=behavior,
                    permissionDecisionReason="Test",
                    **extra,
                )
            )
        if self.deny:
            extra["message"] = "Not now"
        return dict(
            hookSpecificOutput=dict(hookEventName=event, decision=dict(behavior=behavior, **extra))
        )

    def pump(self, seconds):
        end = time.monotonic() + seconds
        while (
            time.monotonic() < end
            and select.select([self.fd], [], [], max(0, end - time.monotonic()))[0]
        ):
            try:
                raw = os.read(self.fd, 65536)
            except OSError:
                break
            self.stream.feed(raw)

    def shown(self, fragment):
        return any(fragment in line for line in self.screen.display)

    def wait(self, check):
        for _ in range(100):
            self.pump(0.08)
            if check():
                return
        raise AssertionError(f"condition timed out, events {self.events}")

    def press(self, data):
        # PTY input only simulates the competing human in this synthetic terminal.
        os.write(self.fd, data)
        self.pump(0.18)

    def exercise(self, project):
        if self.mcp:
            self.wait(lambda: (project / "listed").exists() and self.shown("❯"))
            self.pump(0.5)
            self.press(b"Test")
            self.press(b"\r")
            self.wait(lambda: (project / "opened").exists() and self.shown(ONE))
            assert self.shown("Accept")
            if self.local:
                self.press(b"\x1b[C")
                self.press(b"\r")
                assert self.shown("Pear") and self.shown("❯ Accept")
                self.press(b"\r")
                self.wait(lambda: bool(self.results))
            (project / "win").touch()
            return "form"
        if self.channel:
            self.wait(
                lambda: (project / "initialized").exists() and self.shown("Do you want to proceed?")
            )
            self.pump(0.7)
            assert self.shown("Channels are not currently available")
            assert not (project / "opened").exists()
            return "channel unavailable"

        self.wait(self.ready.is_set)
        self.pump(0.8)
        prompt = "Do you want to proceed?" if self.bash else ONE
        if self.pre:
            assert not self.shown(prompt) and self.shown("PreToolUse")
            assert "PermissionRequest" not in self.events
            visible = "no dialog"
        else:
            assert self.shown(prompt)
            assert self.shown(CMD if self.bash else "Type something else")
            visible = "dialog"
        if self.mode == "idle":
            self.wait(lambda: "Notification" in self.events)
            assert self.notification == "permission_prompt" and self.shown(prompt)
        if self.mode == "timeout":
            # 1 s configured timeout. The eventual remote answer must be inert.
            self.pump(1.7)
            self.release.set()
            assert self.offered.wait(1) and not self.connected
            self.pump(0.25)
            assert self.shown(prompt) and not self.results
        if self.mode in ("draft-text", "local-text"):
            self.press(b"3")
            self.press(b"Apple pie")
            assert self.shown("Apple pie")
            if self.local:
                self.press(b"\r")
        elif self.mode in ("draft-batch", "local-batch"):
            self.press(b"\r")
            assert self.shown(TWO)
            self.press(b" ")
            self.press(b"\x1b[C")
            assert self.shown("Pear") and self.shown("Rice") and self.shown("Submit answers")
            if self.local:
                self.press(b"\r")
        elif self.interrupt:
            if self.bash:
                assert self.shown("4. No")
            self.press(b"4" if self.bash else b"\x1b")
            self.wait(lambda: "Interrupt" in self.events)
        elif self.local:
            self.press(b"\r")
        elif self.race:
            # Release opposite decisions without imposing an expected winner.
            self.release.set()
            os.write(self.fd, b"\r")
        if self.local:
            self.wait(lambda: bool(self.results))
        self.release.set()
        assert self.offered.wait(1)
        return visible

    def check(self, project):
        proof = project / "proof.txt"
        marker = proof.read_text() if proof.exists() else ""
        if self.interrupt or self.channel:
            assert not marker and not self.results and self.post is None
            if self.interrupt:
                assert self.reason == "permission_denied"
            return "no result"
        assert len(self.results) == 1
        result = self.results[0]
        if self.bash:
            denied = result.get("is_error", False)
            assert self.race or denied == (self.deny and not self.local)
            assert marker == ("" if denied else "marker")
            if not self.sdk:
                assert self.events.count("PostToolUse") == int(not denied)
            return "denied, no write" if denied else "one write"
        assert not result.get("is_error")
        content = result["content"]
        if self.mcp:
            fruit = "Pear" if self.local else "Plum"
            assert content == [dict(type="text", text=fruit)]
            return fruit
        local = {ONE: "Apple pie" if self.mode == "local-text" else "Pear"}
        if self.batch:
            local[TWO] = "Rice"
        expected = local if self.local else self.answers
        if not self.sdk:
            assert self.events.count("PostToolUse") == 1
            if self.race:
                assert self.post["answers"] in (local, self.answers)
                expected = self.post["answers"]
            assert self.post["answers"] == expected
        for question, answer in expected.items():
            assert f'"{question}"="{answer}"' in content
        return " / ".join(expected.values())

    def terminal(self, project, env, flags):
        if self.mcp or self.channel:
            sample = dict(command=sys.executable, args=["-B", str(HERE), "mcp", str(project)])
            flags += [
                "--mcp-config",
                json.dumps(dict(mcpServers=dict(sample=sample))),
                "--allowedTools",
                "mcp__sample__ask",
            ]
            if self.channel:
                flags += ["--dangerously-load-development-channels", "server:sample"]
            flags += ["--"]
        if not self.mcp:
            flags += ["Run synthetic check"]
        self.fd, slave = pty.openpty()
        termios.tcsetwinsize(slave, (42, 120))
        proc = subprocess.Popen(
            ["/tmp/claude", *flags],
            cwd=project,
            env=env,
            stdin=slave,
            stdout=slave,
            stderr=slave,
            start_new_session=True,
        )
        os.close(slave)
        try:
            visible = self.exercise(project)
            if not (self.interrupt or self.channel):
                self.wait(lambda: "Stop" in self.events and self.shown("Finished."))
            self.pump(0.5)
            if not self.channel:
                for fragment in (
                    "Do you want to proceed?",
                    "Type something else",
                    "requests your input",
                ):
                    assert not self.shown(fragment)
            return visible
        finally:
            self.release.set()
            proc.terminate()
            try:
                proc.wait(1)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
            os.close(self.fd)

    def test(self, server):
        server.run = self
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            env = environment(root)
            project = root / "project"
            project.mkdir()
            flags = configure(env, project, 1 if self.mode == "timeout" else 25)
            if self.mode == "fake":
                settings = json.loads((root / "settings.json").read_text())
                hook_cmd = settings["hooks"]["Stop"][0]["hooks"][0]["command"]
                subprocess.run(
                    shlex.split(hook_cmd),
                    input=b'{"hook_event_name":"Stop"}',
                    cwd=project,
                    env=env,
                    check=True,
                    stdout=subprocess.DEVNULL,
                )
                assert self.events == ["Stop"]
                version = subprocess.check_output(
                    ["/tmp/claude", "--version"], cwd=project, env=env
                )
                assert version.startswith(b"2.1.346 ")
                print("Hook preflight passed. Claude Code 2.1.346", flush=True)
                return
            print(f"{self.mode:16}", end="", flush=True)
            if self.mode == "print-bash":
                # No terminal at all. Never assume PermissionRequest proves one is present.
                self.release.set()
                subprocess.run(
                    ["/tmp/claude", *flags, "-p", "Run synthetic check"],
                    cwd=project,
                    env=env,
                    stdout=subprocess.DEVNULL,
                    timeout=12,
                    check=True,
                )
                assert self.offered.is_set()
                visible = "headless"
            elif self.sdk:
                subprocess.run(
                    [os.environ["NODE"], "/tmp/host.mjs", self.name],
                    cwd=project,
                    env=env,
                    timeout=12,
                    check=True,
                )
                visible = "SDK callback"
            else:
                visible = self.terminal(project, env, flags)
            print(f"{visible:22} {self.check(project)}   {' '.join(self.events)}", flush=True)


def mcp(project):
    def send(**fields):
        print(json.dumps(dict(jsonrpc="2.0", **fields)), flush=True)

    for line in sys.stdin:
        data = json.loads(line)
        method = data.get("method")
        idx = data.get("id")
        if method == "initialize":
            (project / "initialized").touch()
            send(
                id=idx,
                result=dict(
                    protocolVersion="2025-11-25",
                    capabilities=dict(
                        tools={},
                        experimental={"claude/channel": {}, "claude/channel/permission": {}},
                    ),
                    serverInfo=dict(name="sample", version="1"),
                ),
            )
        elif method == "tools/list":
            (project / "listed").touch()
            send(
                id=idx,
                result=dict(
                    tools=[
                        dict(
                            name="ask",
                            description="Test",
                            inputSchema=dict(type="object", properties={}),
                        )
                    ]
                ),
            )
        elif method == "tools/call":
            call_id = idx
            send(
                id="ask1",
                method="elicitation/create",
                params=dict(
                    mode="form",
                    message=ONE,
                    requestedSchema=dict(
                        type="object",
                        properties=dict(fruit=dict(type="string", enum=["Pear", "Plum"])),
                        required=["fruit"],
                    ),
                ),
            )
            (project / "opened").touch()
            # First form submission or synthetic shrimp answer settles the tool.
            while not (project / "win").exists():
                if select.select([sys.stdin], [], [], 0.02)[0]:
                    answer = json.loads(sys.stdin.readline())
                    if answer.get("id") == "ask1":
                        assert answer["result"]["action"] == "accept"
                        fruit = answer["result"]["content"]["fruit"]
                        break
            else:
                send(
                    method="notifications/cancelled",
                    params=dict(requestId="ask1", reason="answered"),
                )
                fruit = "Plum"
            send(id=call_id, result=dict(content=[dict(type="text", text=fruit)]))
        elif method == "notifications/claude/channel/permission_request":
            (project / "opened").touch()
            send(
                method="notifications/claude/channel/permission",
                params=dict(request_id=data["params"]["request_id"], behavior="deny"),
            )
        elif idx is not None and method:
            send(id=idx, result={})


if __name__ == "__main__":
    assert socket.if_nameindex() == [(1, "lo")] and HERE == Path("/tmp/probe.py")
    if sys.argv[1:] == ["hook"]:
        hook()
    elif sys.argv[1:2] == ["mcp"]:
        mcp(Path(sys.argv[2]))
    else:
        assert os.getpid() == 1 and LOOPBACK.startswith("127.")
        with Server() as server:
            cases = sys.argv[1:] or CASES + (SDK_CASES if Path("/tmp/sdk.mjs").exists() else [])
            assert all(case in CASES + SDK_CASES for case in cases)
            for case in ["fake", *cases]:
                Run(case).test(server)
            server.shutdown()
