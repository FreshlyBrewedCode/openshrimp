#!/bin/sh
# OpenShrimp for Claude Code: tell the local hub what this session is doing.
#
# Runs for every hook event listed in hooks/hooks.json. Reads the event's JSON on stdin and turns
# it into one tiny call to the hub's agents API (docs/agents/claude-code.md has the table):
#
#   PUT    /api/agents/<session id>  {"project":"…","state":"working|needs-you|done|failed",
#                                     "headline":"…","headlineFrom":"…","prompt":"…",
#                                     "detail":"…","question":"…"}
#   DELETE /api/agents/<session id>  (SessionEnd)
#   GET    /api/agents               (at a prompt: what the hub wants of it, see below)
#   PUT    /api/agents/<agent id>    {"parent":"<session id>","state":"working","source":"claude-code",
#                                     "headline":"<agent type>","headlineFrom":"type" | "detail":"…"}
#   DELETE /api/agents/<agent id>    (a subagent: SubagentStart, its tool calls, SubagentStop)
#
# A subagent (Claude Code's Agent tool, #306) is reported as an agent with the session as its
# parent: at SubagentStart with its type ("Explore") as the headline, at each of its own tool
# calls (PreToolUse; the event's agent_id says it is the subagent's) with the tool's detail, so a
# missed stop is noticed, and removed at SubagentStop. It never sends a project: a hub from before
# #306 refuses such a report, so subagents never show there as sessions of their own. The
# subagent's events also report to the session as before (its detail, needs you).
#
# Rules this script keeps, always:
#   - It exits 0 and prints nothing, whatever happens (hub down, no token, odd input).
#   - It is quiet when OpenShrimp is not set up: no client file and no env, no work.
#   - The call runs in the background with short timeouts, so a session never waits for the hub
#     (only SessionEnd waits, at most a second, so a late "done" cannot undo the removal).
#   - It sends the project's name, the state, a short safe hint of the tool (its name plus a
#     program, file or host name) and, unless headline=off, a headline of at most 40 characters:
#     the session's title, else the first line of the user's prompt; and the question when
#     Claude asks one. Only to a loopback URL. Never file contents, commands' arguments, tool
#     output or Claude's answers.
#   - The user's prompt, whole (at most 8,000 characters, the start kept, "…" where it was cut;
#     one line, " as ', no \ or control characters), only when the hub asks for it: at each
#     prompt the script first asks the hub (GET /api/agents) what of the prompt it wants for the
#     headline: "prompt" (its cheap model writes the headline from it; the hub uses it for that
#     and keeps it nowhere), "first-line" (only the headline above; also what a hub that does
#     not answer, or has no cheap model, gets) or "off" (not even the first line: the title or
#     the headline command only). The hub's brain.json says which ("agentHeadlineSource");
#     headline=off here keeps all of it in the session, whatever the hub says.
#   - The headline (and the prompt) is sent once per user turn (UserPromptSubmit); the hub
#     keeps the headline until the next.
#   - POSIX sh, curl, awk, tr, tail and head: nothing else has to be installed (no node, bun or
#     jq). awk and tr run with LC_ALL=C, whatever the user's locale: they work on bytes (UTF-8 is
#     counted by hand where it matters), and gawk in a UTF-8 locale rejects a byte range in a
#     regex, which once silenced the whole hook (#91).
#
# Where it finds the hub: $OPENSHRIMP_CONFIG_DIR (else ${XDG_CONFIG_HOME:-~/.config}/openshrimp)/
# claude-code.env, written by `openshrimp connect claude-code`, with url= and token= lines, and
# optionally headline=off (no headline and no question leave the session: the hub shows plain
# stand-ins) and headline_cmd=<command> (see below). $OPENSHRIMP_URL, $OPENSHRIMP_TOKEN,
# $OPENSHRIMP_HEADLINE and $OPENSHRIMP_HEADLINE_CMD override them.
#
# The headline command (unset by default; the place where a small model's summary plugs in
# later): run at each prompt, in the background, with the hook's JSON on stdin; the first line it
# prints is the headline (cleaned and cut like a prompt). Empty output: the title or prompt rule.

url=
token=
headline=
headline_cmd=
file=${OPENSHRIMP_CONFIG_DIR:-${XDG_CONFIG_HOME:-$HOME/.config}/openshrimp}/claude-code.env
if [ -r "$file" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    case $line in
      url=*) url=${line#url=} ;;
      token=*) token=${line#token=} ;;
      headline=*) headline=${line#headline=} ;;
      headline_cmd=*) headline_cmd=${line#headline_cmd=} ;;
    esac
  done <"$file"
fi
[ -n "$OPENSHRIMP_URL" ] && url=$OPENSHRIMP_URL
[ -n "$OPENSHRIMP_TOKEN" ] && token=$OPENSHRIMP_TOKEN
[ -n "$OPENSHRIMP_HEADLINE" ] && headline=$OPENSHRIMP_HEADLINE
[ -n "$OPENSHRIMP_HEADLINE_CMD" ] && headline_cmd=$OPENSHRIMP_HEADLINE_CMD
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
# is drained. 32 KB hold a prompt of 8,000 characters in any Latin or Cyrillic script.
input=$(
  head -c 32768
  cat >/dev/null
)

# JSON in, eight lines out: method, session id, state, detail, cwd, transcript path, what the
# text is (prompt, question or nothing) and the text: its first line that says something,
# decoded, not yet cleaned. Nothing when the event is not one we report. The program is plain
# POSIX awk (no gawk extras), byte-wise (LC_ALL=C). Everything it prints in the detail comes from
# values it has checked against a strict pattern (tool and file names, hosts), so it holds no quote, backslash or control character and can go into JSON as it is.
out=$(
  printf '%s' "$input" | LC_ALL=C awk '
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
  # The first line of a string value that says something (not blank, not in a code block), at
  # most 2000 bytes of the value read.
  function line1(key,   s, n, i, c, o, k, lines, l, fence) {
    if (!match(J, "\"" key "\"[ \t]*:[ \t]*\"")) return ""
    s = substr(J, RSTART + RLENGTH)
    n = length(s)
    for (i = 1; i <= n && length(o) < 2000; i++) {
      c = substr(s, i, 1)
      if (c == "\"") break
      if (c == "\\") {
        i++
        c = substr(s, i, 1)
        if (c == "n" || c == "r") c = "\n"
        else if (c == "t") c = " "
        else if (c == "u") { i += 4; c = "" }
      }
      o = o c
    }
    k = split(o, lines, "\n")
    for (i = 1; i <= k; i++) {
      l = lines[i]
      if (l ~ /^[ \t]*(```|~~~)/) { fence = !fence; continue }
      if (!fence && l ~ /[A-Za-z0-9\200-\377]/) return l
    }
    return ""
  }
  # A top-level field: one that comes before the tool input (Claude Code writes its own fields
  # first), so a tool argument of the same name is never taken for it.
  function head(key,   t) {
    t = J
    if (match(t, /"tool_input"[ \t]*:/)) t = substr(t, 1, RSTART - 1)
    if (!match(t, "\"" key "\"[ \t]*:[ \t]*\"[^\"]*\"")) return ""
    t = substr(t, RSTART, RLENGTH)
    sub(/^"[^"]*"[ \t]*:[ \t]*"/, "", t)
    sub(/"$/, "", t)
    return t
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
    method = "PUT"; state = "working"; detail = ""; what = ""; text = ""
    # In a subagent (#306): its id and type, when they read as such (an internal agent has no
    # type: not reported).
    aid = head("agent_id"); atype = head("agent_type")
    if (aid !~ /^[A-Za-z0-9._-]+$/ || length(aid) > 57 || aid == sid) aid = ""
    if (atype !~ /^[A-Za-z0-9_.:-]+$/ || length(atype) > 40) aid = ""
    child = ""; cmode = ""
    if (ev == "UserPromptSubmit") { detail = "Thinking"; what = "prompt"; text = line1("prompt") }
    else if (ev == "PostToolUse") detail = "Thinking"
    else if (ev == "PostToolUseFailure") {
      if (has("is_interrupt", "true")) { state = "done"; detail = "Interrupted" }
      else detail = "Thinking"
    }
    else if (ev == "PreToolUse") {
      t = str("tool_name")
      if (t == "AskUserQuestion" || t == "ExitPlanMode") {
        state = "needs-you"; detail = needs(t)
        if (t == "AskUserQuestion") { what = "question"; text = line1("question") }
      }
      else {
        detail = tool(t)
        if (aid != "") { child = aid; cmode = "beat" }
      }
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
      state = "failed"
      e = str("error")
      gsub(/_/, " ", e)
      detail = e ~ /^[a-z ]+$/ ? "Error · " e : "Error"
    }
    else if (ev == "SessionEnd") method = "DELETE"
    else if (ev == "SubagentStart" || ev == "SubagentStop") {
      if (aid == "") exit
      method = "NONE"; child = aid; cmode = ev == "SubagentStart" ? "start" : "stop"
    }
    else exit
    print method; print sid; print state; print detail; print str("cwd")
    print str("transcript_path"); print what; print text
    print child; print cmode; print atype
  }'
)
[ -n "$out" ] || exit 0
# Line by line, in the shell itself: a here-document would be a temp file in some shells (bash
# writes one), and the text can be the first line of a prompt.
NL='
'
rest=$out$NL
take() {
  field=${rest%%"$NL"*}
  rest=${rest#*"$NL"}
}
take && method=$field
take && sid=$field
take && state=$field
take && detail=$field
take && cwd=$field
take && transcript=$field
take && what=$field
take && text=$field
take && child=$field
take && cmode=$field
take && atype=$field

# The session's project: the directory's name; in a git worktree the main repository's name.
# Read straight from .git (no git process). The directory is where Claude Code was started (not
# where it has cd'd to), so the name never jumps.
proj=${CLAUDE_PROJECT_DIR:-$cwd}
proj=${proj%/}
name=${proj##*/}
d=$proj
while [ -n "$d" ]; do
  if [ -e "$d/.git" ]; then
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
    break
  fi
  d=${d%/*}
done
[ -n "$name" ] || name=claude
case $name in
  *'"'* | *'\'* | *[[:cntrl:]]*) name=$(printf '%s' "$name" | LC_ALL=C tr -d '"\\[:cntrl:]') ;;
esac
# At most 24 characters, never half of one (the shell's ${#…} and printf count bytes or
# characters depending on the shell and the locale).
case $name in
  ?????????????????????????*)
    name=$(printf '%s\n' "$name" | LC_ALL=C awk '
    BEGIN { for (i = 128; i < 192; i++) CONT = CONT sprintf("%c", i) }
    {
      n = length($0); chars = 0
      for (i = 1; i <= n; i++)
        if (!index(CONT, substr($0, i, 1))) { if (chars == 24) break; chars++ }
      print substr($0, 1, i - 1)
      exit
    }')
    ;;
esac

# A line of text as a headline: plain words. Markdown marks go (headings, quotes, list bullets,
# emphasis, code ticks, links keep their text), a URL becomes its host (a query string can hold
# a secret), white space is one space, " becomes ' and \ and control characters go (the text
# goes into JSON as it is), and it is cut at a word boundary to 40 characters (UTF-8 aware,
# with an ellipsis). Empty when nothing is left.
clean() {
  LC_ALL=C awk '
  BEGIN { for (i = 128; i < 192; i++) CONT = CONT sprintf("%c", i) }
  {
    s = $0
    gsub(/[[:cntrl:]]/, " ", s)
    gsub(/\\/, "", s)
    gsub(/"/, "\047", s)
    sub(/^[ ]*((#+|>+|[-*+]|[0-9]+[.)])[ ]+)+/, "", s)
    sub(/^\[[ xX]\][ ]+/, "", s)
    while (match(s, /!?\[[^]]*\]\([^)]*\)/)) {
      t = substr(s, RSTART, RLENGTH)
      sub(/^!?\[/, "", t); sub(/\]\(.*$/, "", t)
      s = substr(s, 1, RSTART - 1) t substr(s, RSTART + RLENGTH)
    }
    while (match(s, /[A-Za-z][A-Za-z0-9+.-]*:\/\/[^ \/?#]+[^ ]*/)) {
      t = substr(s, RSTART, RLENGTH)
      sub(/^[^:]*:\/\//, "", t); sub(/[\/?#].*$/, "", t); sub(/^.*@/, "", t)
      s = substr(s, 1, RSTART - 1) t substr(s, RSTART + RLENGTH)
    }
    gsub(/\*\*|__|~~|`/, "", s)
    gsub(/(^|[ ])[*_]/, " ", s)
    gsub(/[*_]([ ]|$)/, " ", s)
    gsub(/[ ]+/, " ", s)
    sub(/^ /, "", s); sub(/ $/, "", s)
    # Count characters, not bytes: a UTF-8 continuation byte is no new character.
    n = length(s); chars = 0
    for (i = 1; i <= n; i++) if (!index(CONT, substr(s, i, 1))) chars++
    if (chars > 40) {
      chars = 0; cut = 0; space = 0; spacechars = 0
      for (i = 1; i <= n; i++) {
        c = substr(s, i, 1)
        if (!index(CONT, c)) { if (chars == 39) break; chars++ }
        cut = i
        if (c == " ") { space = i - 1; spacechars = chars - 1 }
      }
      s = substr(s, 1, spacechars >= 20 ? space : cut)
      sub(/[ ,;:.-]+$/, "", s)
      s = s "\342\200\246"
    }
    print s
    exit
  }'
}

# The session's title, if Claude Code has one in the transcript: one the user (or the app it
# runs in) gave it, else the one Claude Code generated. Only the transcript's last 256 KB is read.
title() {
  [ -f "$transcript" ] && [ -r "$transcript" ] || return 0
  tail -c 262144 "$transcript" 2>/dev/null | LC_ALL=C awk '
  function val(key,   s, o, i, n, c) {
    if (!match($0, "\"" key "\":\"")) return ""
    s = substr($0, RSTART + RLENGTH); n = length(s)
    for (i = 1; i <= n && length(o) < 400; i++) {
      c = substr(s, i, 1)
      if (c == "\"") break
      if (c == "\\") { i++; c = substr(s, i, 1); if (c == "n" || c == "t" || c == "r") c = " "; else if (c == "u") { i += 4; c = "" } }
      o = o c
    }
    return o
  }
  /"type":"custom-title"/ { t = val("customTitle"); if (t != "") custom = t }
  /"type":"ai-title"/ { t = val("aiTitle"); if (t != "") ai = t }
  END { if (custom != "") print custom; else if (ai != "") print ai }'
}

# The user's whole prompt as one line of plain text for the hub's headline job, at most $1
# characters (UTF-8 aware), "…" where it was cut (also when the input read ended inside it).
# JSON escapes are decoded: line ends, tabs and control characters become spaces, " becomes '
# and \ goes (the text goes into JSON as it is). Empty when it says nothing.
prompt_text() {
  printf '%s' "$input" | LC_ALL=C awk -v max="$1" '
  BEGIN {
    for (i = 128; i < 192; i++) CONT = CONT sprintf("%c", i)
    for (i = 192; i < 224; i++) LEAD2 = LEAD2 sprintf("%c", i)
    for (i = 224; i < 240; i++) LEAD3 = LEAD3 sprintf("%c", i)
    for (i = 240; i < 248; i++) LEAD4 = LEAD4 sprintf("%c", i)
  }
  # Without the bytes of a character the read cut in half (its lead byte and what followed it).
  function whole(s,   n, i, c, need) {
    n = length(s)
    for (i = n; i > 0 && i > n - 4; i--) {
      c = substr(s, i, 1)
      if (index(CONT, c)) continue
      need = index(LEAD4, c) ? 4 : index(LEAD3, c) ? 3 : index(LEAD2, c) ? 2 : 1
      return n - i + 1 < need ? substr(s, 1, i - 1) : s
    }
    return s
  }
  { J = J $0 "\n" }
  END {
    if (!match(J, /"prompt"[ \t]*:[ \t]*"/)) exit
    s = substr(J, RSTART + RLENGTH)
    match(s, /^([^"\\]|\\.)*/)
    raw = substr(s, 1, RLENGTH)
    cut = substr(s, RLENGTH + 1, 1) != "\""
    gsub(/\\\\/, " ", raw)
    gsub(/\\u[0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f][0-9A-Fa-f]/, " ", raw)
    gsub(/\\[nrtbf]/, " ", raw)
    gsub(/\\"/, "\047", raw)
    gsub(/\\/, "", raw)
    gsub(/[[:cntrl:]]/, " ", raw)
    gsub(/"/, "\047", raw)
    gsub(/[ ]+/, " ", raw)
    sub(/^ /, "", raw); sub(/ $/, "", raw)
    # The read (32 KB) ended inside the prompt: maybe inside a character too (its first bytes
    # are the last ones here: the line end awk added and a cut escape are gone by now).
    if (cut) raw = whole(raw)
    if (raw !~ /[A-Za-z0-9\200-\377]/) exit
    n = length(raw)
    if (n > max - 1) {
      chars = 0
      for (i = 1; i <= n; i++)
        if (!index(CONT, substr(raw, i, 1))) { if (chars == max - 1) break; chars++ }
      if (i <= n) { raw = substr(raw, 1, i - 1); cut = 1 }
    }
    if (cut) { sub(/ $/, "", raw); raw = raw "\342\200\246" }
    print raw
  }'
}

# What of the prompt the hub wants for the headline (GET /api/agents): prompt, first-line or
# off, and the most characters of a prompt (never more than this script reads: 8,000). A hub
# that does not answer it (an older one) gets the first line, as before.
PROMPT_MAX=8000
wanted() {
  printf '%s\n' "url = \"$url/api/agents\"" "header = \"Authorization: Bearer $token\"" \
    silent 'noproxy = "*"' 'connect-timeout = 1' 'max-time = 1' | curl -q -K - 2>/dev/null
}

# The headline (once per turn, at the prompt) or the question (when Claude asks one).
send_headline=
question=
case $headline in off | OFF | Off | no | false | 0) what= ;; esac
if [ "$what" = question ]; then
  question=$(printf '%s\n' "$text" | clean)
elif [ "$what" = prompt ]; then
  send_headline=1
fi

# One call to the hub, for $target. The config comes on stdin through a pipe from printf (a shell builtin,
# so no process gets it as arguments, and no here-document: bash writes those to a temp file),
# so neither the token nor the body (the prompt) shows up in `ps` or on disk; -q skips ~/.curlrc
# and noproxy keeps a configured proxy out of a loopback call.
send() {
  printf '%s\n' "url = \"$url/api/agents/$target\"" "request = \"$method\"" \
    "header = \"Authorization: Bearer $token\"" 'header = "Content-Type: application/json"' \
    "$body" silent 'output = "/dev/null"' 'noproxy = "*"' 'connect-timeout = 1' \
    "max-time = $maxtime" | curl -q -K - >/dev/null 2>&1
}
# One JSON field for the curl config: ,\"key\":\"value\" (values hold no " or \).
field() { [ -n "$2" ] && printf ',\\"%s\\":\\"%s\\"' "$1" "$2"; }
body=
maxtime=2
target=$sid

# A subagent (#306): its own report, in the background, beside the session's (if any). Its type
# is the headline at its start (the detail "Agent · <type>" says it already); no project.
if [ -n "$child" ]; then
  (
    target=$child
    if [ "$cmode" = stop ]; then
      method=DELETE
      body=
    else
      method=PUT
      if [ "$cmode" = start ]; then
        extra="$(field headline "$atype")$(field headlineFrom type)"
      else
        extra=$(field detail "$detail")
      fi
      body="data-binary = \"{\\\"parent\\\":\\\"$sid\\\",\\\"state\\\":\\\"working\\\",\\\"source\\\":\\\"claude-code\\\"$extra}\""
    fi
    send
  ) </dev/null >/dev/null 2>&1 &
fi
[ "$method" = NONE ] && exit 0

if [ "$method" = PUT ]; then
  (
    hl=
    from=
    prompt=
    if [ -n "$send_headline" ]; then
      answer=$(wanted)
      case $answer in
        *'"source":"prompt"'*) source=prompt ;;
        *'"source":"off"'*) source=off ;;
        *) source=first-line ;;
      esac
      max=${answer#*\"promptMax\":}
      max=${max%%[!0-9]*}
      case $max in
        [1-9] | [1-9][0-9] | [1-9][0-9][0-9] | [1-9][0-9][0-9][0-9]) ;;
        *) max=$PROMPT_MAX ;;
      esac
      [ "$max" -le "$PROMPT_MAX" ] || max=$PROMPT_MAX
      if [ -n "$headline_cmd" ]; then
        hl=$(printf '%s' "$input" | sh -c "$headline_cmd" 2>/dev/null | head -n 1 | clean)
        [ -n "$hl" ] && from=command
      fi
      if [ -z "$hl" ]; then
        hl=$(title | clean)
        [ -n "$hl" ] && from=title
      fi
      if [ -z "$hl" ] && [ "$source" != off ]; then
        hl=$(printf '%s\n' "$text" | clean)
        [ -n "$hl" ] && from=prompt
      fi
      [ "$source" = prompt ] && [ "$from" != command ] && prompt=$(prompt_text "$max")
    fi
    body="data-binary = \"{\\\"project\\\":\\\"$name\\\",\\\"state\\\":\\\"$state\\\",\\\"source\\\":\\\"claude-code\\\"$(field headline "$hl")$(field headlineFrom "$from")$(field prompt "$prompt")$(field question "$question")$(field detail "$detail")}\""
    send
  ) </dev/null >/dev/null 2>&1 &
else
  maxtime=1
  send </dev/null >/dev/null 2>&1
fi
exit 0
