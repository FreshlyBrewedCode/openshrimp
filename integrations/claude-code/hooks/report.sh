#!/bin/sh
# OpenShrimp for Claude Code: tell the local hub what this session is doing.
#
# Runs for every hook event listed in hooks/hooks.json. Reads the event's JSON on stdin and turns
# it into one tiny call to the hub's agents API (docs/agents/claude-code.md has the table):
#
#   PUT    /api/agents/<session id>  {"label":"project · branch","state":"working|needs-you|done","detail":"…"}
#   DELETE /api/agents/<session id>  (SessionEnd)
#
# Rules this script keeps, always:
#   - It exits 0 and prints nothing, whatever happens (hub down, no token, odd input).
#   - It is quiet when OpenShrimp is not set up: no client file and no env, no work.
#   - The call runs in the background with short timeouts, so a session never waits for the hub
#     (only SessionEnd waits, at most a second, so a late "done" cannot undo the removal).
#   - It sends only the project and branch name, the state and a short safe hint (the tool's name
#     plus a program, file or host name). Never prompts, file contents, commands' arguments or
#     tool output. Only to a loopback URL.
#   - POSIX sh, curl, awk and head: nothing else has to be installed (no node, bun or jq).
#
# Where it finds the hub: $OPENSHRIMP_CONFIG_DIR (else ${XDG_CONFIG_HOME:-~/.config}/openshrimp)/
# claude-code.env, written by `openshrimp connect claude-code`, with url= and token= lines.
# $OPENSHRIMP_URL and $OPENSHRIMP_TOKEN override them.

url=
token=
file=${OPENSHRIMP_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/openshrimp}/claude-code.env
if [ -r "$file" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    case $line in
      url=*) url=${line#url=} ;;
      token=*) token=${line#token=} ;;
    esac
  done <"$file"
fi
[ -n "$OPENSHRIMP_URL" ] && url=$OPENSHRIMP_URL
[ -n "$OPENSHRIMP_TOKEN" ] && token=$OPENSHRIMP_TOKEN
url=${url%/}

# Not set up, or not a loopback URL: nothing to do (and the token never leaves this machine).
# The input is still drained, so Claude Code never writes into a closed pipe.
ready=
if [ -n "$token" ] && [ -n "$url" ]; then
  case $url in
    *[!A-Za-z0-9.:/_\[\]-]*) ;;
    http://127.0.0.1:* | http://localhost:* | "http://[::1]:"*)
      case $token in *[!A-Za-z0-9_-]*) ;; *) ready=1 ;; esac
      ;;
  esac
fi
if [ -z "$ready" ]; then
  cat >/dev/null
  exit 0
fi

# The head of the input is all we need (PostToolUse can carry megabytes of tool output); the rest
# is drained.
input=$(
  head -c 16384
  cat >/dev/null
)

# JSON in, five lines out: method, session id, state, detail, cwd. Nothing when the event is not
# one we report. The program is plain POSIX awk (no gawk extras). Everything it prints in the
# detail comes from values it has checked against a strict pattern (tool and file names, hosts),
# so it holds no quote, backslash or control character and can go into JSON as it is.
out=$(
  printf '%s' "$input" | awk '
  # The first "key": "value" of the input, escapes decoded, at most 200 characters.
  function str(key,   s, n, i, c, o) {
    if (!match(J, "\"" key "\"[ \t]*:[ \t]*\"")) return ""
    s = substr(J, RSTART + RLENGTH)
    n = length(s)
    for (i = 1; i <= n && length(o) < 200; i++) {
      c = substr(s, i, 1)
      if (c == "\"") break
      if (c == "\\") {
        i++
        c = substr(s, i, 1)
        if (c == "n" || c == "t" || c == "r") c = " "
        else if (c == "u") { i += 4; c = "?" }
      }
      o = o c
    }
    return o
  }
  function has(key, val) {
    return match(J, "\"" key "\"[ \t]*:[ \t]*" val) > 0
  }
  function base(p) { sub(/[\/\\]+$/, "", p); sub(/^.*[\/\\]/, "", p); return p }
  # A file name worth showing: plain characters, and nothing that smells of a secret.
  function safefile(f,   l) {
    l = tolower(f)
    if (f !~ /^[A-Za-z0-9._@+ -]+$/ || length(f) > 40) return ""
    if (l ~ /(secret|token|passw|credential|apikey|api_key|private|\.env|\.pem$|\.key$|id_rsa|id_ed25519|\.p12$|\.pfx$|\.kdbx$|netrc|npmrc)/) return ""
    return f
  }
  # Bash: the program, and the subcommand of well-known tools ("bun test", "git status"): never
  # an argument, a path, a URL or an assignment (those are where secrets live).
  function shell(cmd,   w, b, sc, third, rest, k) {
    rest = cmd
    for (k = 0; k < 4; k++) {
      sub(/^[ \t]+/, "", rest)
      while (match(rest, /^[A-Za-z_][A-Za-z0-9_]*=[^ \t]*[ \t]+/)) rest = substr(rest, RLENGTH + 1)
      w = rest
      sub(/[ \t;&|()<>].*$/, "", w)
      b = base(w)
      if (b == "cd" && match(rest, /(&&|;)/)) { rest = substr(rest, RSTART + RLENGTH); continue }
      if (b == "sudo" || b == "time" || b == "env" || b == "nohup" || b == "exec") {
        rest = substr(rest, length(w) + 1); continue
      }
      break
    }
    w = base(w)
    if (w !~ /^[A-Za-z0-9._+-]+$/ || length(w) > 20) return ""
    if (w ~ /^(git|bun|bunx|npm|npx|pnpm|yarn|cargo|make|nix|go|python|python3|node|deno|pip|uv|docker|kubectl|just|rustup|tsc|gh|claude|openshrimp)$/) {
      sub(/^[^ \t]+[ \t]+/, "", rest)
      sc = rest
      sub(/[ \t;&|()<>].*$/, "", sc)
      if (sc ~ /^[a-z][a-z0-9:-]*$/ && length(sc) <= 16) {
        w = w " " sc
        if (sc == "run") {
          third = rest
          sub(/^[^ \t]+[ \t]+/, "", third)
          sub(/[ \t;&|()<>].*$/, "", third)
          if (third ~ /^[A-Za-z0-9:_-]+$/ && length(third) <= 16) w = w " " third
        }
      }
    }
    return w
  }
  # A tool call, made human: "Bash · bun test", "Edit · server.ts", "openshrimp · show".
  function tool(name, plain,   hint, host, parts, n, srv) {
    if (name ~ /^mcp__/) {
      n = split(name, parts, "__")
      srv = parts[2]
      if (srv ~ /^plugin_/) sub(/^.*_/, "", srv)
      return n >= 3 && srv != "" ? srv " · " parts[3] : "MCP"
    }
    if (name !~ /^[A-Za-z][A-Za-z0-9_-]*$/ || length(name) > 24) return ""
    hint = ""
    if (plain) hint = ""
    else if (name == "Bash") hint = shell(str("command"))
    else if (name == "Edit" || name == "Write" || name == "MultiEdit" || name == "Read")
      hint = safefile(base(str("file_path")))
    else if (name == "NotebookEdit") hint = safefile(base(str("notebook_path")))
    else if (name == "WebFetch") {
      host = str("url")
      sub(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//, "", host)
      sub(/[\/?#].*$/, "", host)
      sub(/^.*@/, "", host)
      sub(/:[0-9]*$/, "", host)
      if (host ~ /^[A-Za-z0-9.-]+$/ && length(host) <= 40) hint = host
    }
    else if (name == "Agent" || name == "Task") {
      hint = str("subagent_type")
      if (hint !~ /^[A-Za-z0-9_-]+$/ || length(hint) > 24) hint = ""
    }
    return hint != "" ? name " · " hint : name
  }
  # What a session waits for when it needs the user.
  function needs(name) {
    if (name == "AskUserQuestion") return "Question"
    if (name == "ExitPlanMode") return "Review plan"
    name = tool(name, 1)
    return name != "" ? "Allow " name : "Permission"
  }
  { J = J $0 "\n" }
  END {
    ev = str("hook_event_name")
    sid = str("session_id")
    if (sid !~ /^[A-Za-z0-9._-]+$/ || length(sid) > 57) exit
    method = "PUT"; state = "working"; detail = ""
    if (ev == "UserPromptSubmit" || ev == "PostToolUse") detail = "Thinking"
    else if (ev == "PostToolUseFailure") {
      if (has("is_interrupt", "true")) { state = "done"; detail = "Interrupted" }
      else detail = "Thinking"
    }
    else if (ev == "PreToolUse") {
      t = str("tool_name")
      if (t == "AskUserQuestion" || t == "ExitPlanMode") { state = "needs-you"; detail = needs(t) }
      else detail = tool(t)
    }
    else if (ev == "PermissionRequest") { state = "needs-you"; detail = needs(str("tool_name")) }
    else if (ev == "Notification") {
      nt = str("notification_type")
      # No tool name here (the message just says "Claude needs your permission"), and the
      # PermissionRequest hook has usually said more already: no detail, so the hub keeps its.
      if (nt == "permission_prompt") state = "needs-you"
      else if (nt == "elicitation_dialog" || nt == "elicitation_url_dialog") { state = "needs-you"; detail = "Question" }
      else if (nt == "agent_needs_input") { state = "needs-you"; detail = "Input" }
      else if (nt == "idle_prompt") state = "done"
      else exit
    }
    else if (ev == "Stop") state = "done"
    else if (ev == "StopFailure") {
      state = "done"
      e = str("error")
      gsub(/_/, " ", e)
      detail = e ~ /^[a-z ]+$/ ? "Error · " e : "Error"
    }
    else if (ev == "SessionEnd") method = "DELETE"
    else exit
    print method; print sid; print state; print detail; print str("cwd")
  }'
)
[ -n "$out" ] || exit 0
{
  IFS= read -r method
  IFS= read -r sid
  IFS= read -r state
  IFS= read -r detail
  IFS= read -r cwd
} <<EOF
$out
EOF

# The session's label: project directory name and git branch ("openshrimp · main"). Read straight
# from .git (no git process); in a git worktree it is the main repository's name. The directory
# is where Claude Code was started (not where it has cd'd to), so the label never jumps.
proj=${CLAUDE_PROJECT_DIR:-$cwd}
proj=${proj%/}
name=${proj##*/}
branch=
d=$proj
while [ -n "$d" ]; do
  if [ -e "$d/.git" ]; then
    gitdir=$d/.git
    name=${d##*/}
    if [ -f "$d/.git" ]; then
      read -r gitdir <"$d/.git" || :
      gitdir=${gitdir#gitdir: }
      case $gitdir in /*) ;; *) gitdir=$d/$gitdir ;; esac
      case $gitdir in
        */.git/worktrees/*)
          main=${gitdir%/.git/worktrees/*}
          name=${main##*/}
          ;;
      esac
    fi
    if read -r head <"$gitdir/HEAD"; then
      case $head in "ref: refs/heads/"*) branch=${head#ref: refs/heads/} ;; esac
    fi
    break
  fi
  d=${d%/*}
done
[ -n "$name" ] || name=claude
if [ -n "$branch" ]; then
  label="$name · $branch"
  [ ${#label} -gt 24 ] && label=$(printf '%.14s · %.7s' "$name" "$branch")
else
  label=$name
  [ ${#label} -gt 24 ] && label=$(printf '%.24s' "$name")
fi
case $label in
  *'"'* | *'\'* | *[[:cntrl:]]*) label=$(printf '%s' "$label" | tr -d '"\\[:cntrl:]') ;;
esac

# One call to the hub. The config comes on stdin, so the token never shows up in `ps`;
# -q skips ~/.curlrc and noproxy keeps a configured proxy out of a loopback call.
send() {
  curl -q -K - >/dev/null 2>&1 <<EOF
url = "$url/api/agents/$sid"
request = "$method"
header = "Authorization: Bearer $token"
header = "Content-Type: application/json"
$body
silent
output = "/dev/null"
noproxy = "*"
connect-timeout = 1
max-time = $maxtime
EOF
}
body=
maxtime=2
if [ "$method" = PUT ]; then
  body="data-binary = \"{\\\"label\\\":\\\"$label\\\",\\\"state\\\":\\\"$state\\\""
  [ -n "$detail" ] && body="$body,\\\"detail\\\":\\\"$detail\\\""
  body="$body}\""
  send </dev/null >/dev/null 2>&1 &
else
  maxtime=1
  send </dev/null >/dev/null 2>&1
fi
exit 0
