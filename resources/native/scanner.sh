#!/bin/sh
# Doremon POSIX scanner (macOS / Linux).
# Emits the same tab-separated stream as scanner.ps1 so the UI is identical:
#   BEGIN <tsMs> <cores>
#   P <pid> <name> <cpuSeconds> <memBytes> <threads> <title>   (Windows also appends details, metrics and ppid)
#   I <path> <base64Png>              (Windows only, once per path)
#   L <proto> <address> <port> <state> <pid>
#   M <processSource> <socketSource>
#   A <0|1>                           (Windows only)
#   END <tsMs>
#
# Usage: sh scanner.sh [intervalMs]

interval="${1:-2000}"
parent="${2:-0}"

# One scanner per app instance. A page reload creates a new JavaScript context
# that cannot see the previous helper, so each helper claims a lock named after
# the app's PID. A newer helper overwrites the lock; the older one sees the new
# token and exits. Keying by parent keeps two Doremon windows independent.
lock="${TMPDIR:-/tmp}/doremon-scanner-$parent.lock"
token="$$-$(date +%s)"

lock_token() { sed -n '1p' "$lock" 2>/dev/null; }
lock_pid() { sed -n '2p' "$lock" 2>/dev/null; }
owns_lock() { [ "$(lock_token)" = "$token" ]; }
write_lock() { printf '%s\n%s\n' "$token" "$$" > "$lock" 2>/dev/null; }

case "$(uname -s)" in
  Darwin) os_name=mac ;;
  *) os_name=linux ;;
esac

cores=$(getconf _NPROCESSORS_ONLN 2>/dev/null || sysctl -n hw.ncpu 2>/dev/null || echo 1)
[ -z "$cores" ] && cores=1

now_ms() { echo $(($(date +%s) * 1000)); }

# scan_sockets picks the first of these that is installed; report the choice in
# the M line so the app can show which path is producing the snapshot.
if command -v lsof >/dev/null 2>&1; then socket_tool=lsof
elif command -v ss >/dev/null 2>&1; then socket_tool=ss
else socket_tool=netstat
fi

scan_processes() {
  if [ "$os_name" = mac ]; then
    ps -axo pid=,time=,rss=,comm= 2>/dev/null | awk '
      function to_seconds(t,   parts, n, secs, i) {
        secs = 0
        if (t ~ /-/) { split(t, parts, "-"); secs = parts[1] * 86400; t = parts[2] }
        n = split(t, parts, ":")
        if (n == 3) secs += parts[1] * 3600 + parts[2] * 60 + parts[3]
        else if (n == 2) secs += parts[1] * 60 + parts[2]
        else secs += t
        return secs
      }
      {
        pid = $1
        cpu = to_seconds($2)
        rss = $3
        name = $4
        for (i = 5; i <= NF; i++) name = name " " $i
        printf "P\t%s\t%s\t%.2f\t%d\t0\t\n", pid, name, cpu, rss * 1024
      }'
  else
    ps -eo pid=,times=,rss=,nlwp=,comm= 2>/dev/null | awk '{
      pid = $1
      cpu = $2
      rss = $3
      thr = $4
      name = $5
      for (i = 6; i <= NF; i++) name = name " " $i
      printf "P\t%s\t%s\t%s\t%d\t%s\t\n", pid, name, cpu, rss * 1024, thr
    }'
  fi
}

scan_sockets() {
  if command -v lsof >/dev/null 2>&1; then
    lsof -nP -iTCP -iUDP -F pcnPT 2>/dev/null | awk '
      /^p/ { pid = substr($0, 2); state = "" }
      /^P/ { proto = tolower(substr($0, 2)); state = "" }
      /^T/ { t = substr($0, 2); sub(/^ST=/, "", t); state = t }
      /^n/ {
        name = substr($0, 2)
        idx = 0
        for (i = length(name); i > 0; i--) { if (substr(name, i, 1) == ":") { idx = i; break } }
        addr = (idx > 1) ? substr(name, 1, idx - 1) : "*"
        port = (idx > 0) ? substr(name, idx + 1) : name
        gsub(/^\[/, "", addr); gsub(/\]$/, "", addr)
        if (port !~ /^[0-9]+$/) next
        printf "L\t%s\t%s\t%s\t%s\t%s\n", proto, addr, port, (state == "" ? "Bound" : state), pid
      }'
    return
  fi

  if command -v ss >/dev/null 2>&1; then
    ss -tulnpH 2>/dev/null | awk '{
      netid = tolower($1)
      state = $2
      local = $5
      idx = 0
      for (i = length(local); i > 0; i--) { if (substr(local, i, 1) == ":") { idx = i; break } }
      addr = substr(local, 1, idx - 1)
      port = substr(local, idx + 1)
      gsub(/^\[/, "", addr); gsub(/\]$/, "", addr)
      pid = 0
      if (match($0, /pid=[0-9]+/)) pid = substr($0, RSTART + 4, RLENGTH - 4)
      if (state == "UNCONN") state = "Bound"
      printf "L\t%s\t%s\t%s\t%s\t%s\n", netid, addr, port, state, pid
    }'
    return
  fi

  # Last resort: netstat listeners only, without process attribution.
  netstat -an 2>/dev/null | awk '
    $1 ~ /^(tcp|udp)/ && ($6 == "LISTEN" || $6 == "LISTENING" || $1 == "udp") {
      proto = ($1 ~ /^udp/) ? "udp" : "tcp"
      local = $4
      idx = 0
      for (i = length(local); i > 0; i--) { if (substr(local, i, 1) == ":") { idx = i; break } }
      addr = substr(local, 1, idx - 1)
      port = substr(local, idx + 1)
      gsub(/^\[/, "", addr); gsub(/\]$/, "", addr)
      if (port !~ /^[0-9]+$/) next
      print "L\t" proto "\t" addr "\t" port "\t" ((proto == "udp") ? "Bound" : "Listen") "\t0"
    }'
}

old_pid=$(lock_pid)
case "$old_pid" in
  ''|*[!0-9]*) old_pid= ;;
esac
write_lock
if ! owns_lock; then
  # A stale handle can block the write; removing the file also tells any old
  # reader that it no longer owns the lock.
  rm -f "$lock" 2>/dev/null
  write_lock
fi
owns_lock || exit 0
i=0
while [ -n "$old_pid" ] && [ "$old_pid" -ne $$ ] && kill -0 "$old_pid" 2>/dev/null && [ "$i" -lt 20 ]; do
  sleep 0.1
  i=$((i + 1))
done
if [ -n "$old_pid" ] && [ "$old_pid" -ne $$ ] && kill -0 "$old_pid" 2>/dev/null; then
  # A previous helper can be stuck writing to a pipe whose reader is gone.
  # Validate that it is a scanner and that its parent argument is this window's
  # PID before terminating it: a stale lock can name a PID the system has since
  # reused, possibly another window's helper. This helper receives the parent
  # as its last argument, so compare that token exactly rather than as a
  # substring.
  old_cmd=$(ps -p "$old_pid" -o args= 2>/dev/null)
  case "$old_cmd" in
    *scanner.sh*)
      old_parent=$(printf '%s\n' "$old_cmd" | sed -e 's/[[:space:]]*$//' -e 's/.*[[:space:]]//')
      if [ "$old_parent" = "$parent" ]; then
        kill "$old_pid" 2>/dev/null
      fi
      ;;
  esac
  sleep 0.5
fi
owns_lock || exit 0

while :; do
  owns_lock || exit 0
  # Exit when the app is gone, so a quit app cannot leave this scanner polling forever.
  if [ "$parent" -gt 0 ] 2>/dev/null && ! kill -0 "$parent" 2>/dev/null; then exit 0; fi

  started=$(now_ms)
  printf 'BEGIN\t%s\t%s\n' "$started" "$cores"
  scan_processes
  scan_sockets
  printf 'M\tps\t%s\n' "$socket_tool"
  printf 'END\t%s\n' "$(now_ms)"

  elapsed=$(($(now_ms) - started))
  wait_ms=$((interval - elapsed))
  [ "$wait_ms" -lt 250 ] && wait_ms=250
  # Check ownership while waiting so a takeover does not have to wait a whole
  # interval (the old helper may be sleeping when the new page starts).
  remaining=$wait_ms
  while [ "$remaining" -gt 0 ]; do
    owns_lock || exit 0
    step=250
    [ "$remaining" -lt 250 ] && step=$remaining
    sleep "$(awk -v ms="$step" 'BEGIN { printf "%.3f", ms / 1000 }')"
    remaining=$((remaining - step))
  done
done
