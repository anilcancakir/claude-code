# QA tool detection

Read by `ac:qa` (to fill `Tool` and `Viewports` in `brief.md`) and by `ac:qa-tester` (to run cases). The kind of target picks the tool that drives new cases; a browser suite the project already ships runs once, as a regression case. Any preflight failure below ends in a fallback or in `could-not-run` with the reason in the report; it never becomes a question to the user.

## Choosing the tool

Take the first row that matches, unless the project's `CLAUDE.md` or `.ac/qa/learnings.md` names another tool for QA.

| Target | New cases run with | Fallback |
|---|---|---|
| Flutter app that wires the `tapir` package, its web build included | Tapir | agent-browser, for a web build only |
| Flutter app without Tapir | agent-browser on a web build, else the project's `integration_test` suite | none |
| Web app or static site | agent-browser | playwright-cli |
| CLI, API or library | the command itself, `curl`, the project's test runner | none |

A Flutter app stays in Tapir, and it runs on `flutter-tester`, the windowless device in the Flutter SDK, whenever the installed packages support that (Tester session below says how to tell). Such a run opens no browser, neither for a case nor after the cases: what the tester cannot show goes under `### Could not run` as not covered. Another device replaces the tester for the whole run, never as a second pass, and only when the user asked for one, when the change under test cannot run on the tester (a URL or deep link, browser Back, a `kIsWeb` branch, a web-only or native plugin), or when the packages do not support it. A Chrome boot command in `CLAUDE.md` or `.ac/qa/learnings.md` is how an earlier run started the app, not a request for Chrome.

In a Chrome session of Tapir a browser tool enters only for what Tapir cannot do there: the phone-width case, a security probe, real browser keys, or the network log. `ac:qa` prepares the agent-browser wrapper for every such session whose `Viewports` hold a phone, or that has one of the others, and names it in `Tool`.

Record the result in `brief.md` as the tool name plus the exact invocations from the sections below, and add the `Project suites` command when the project has one.

## Light on the machine

The user keeps working while a run goes on, so a run takes neither their focus nor their memory.

- Browsers run headless. No `--headed`, no `open -a`, no `playwright-cli show`.
- Never bring a window to the front: no `osascript ... activate`, no `Page.bringToFront`. A case that works only in the front window is BLOCKED with that reason.
- Boot a simulator with `xcrun simctl boot <id>` and an emulator with `-no-window`, so neither opens a window.
- One browser per run. A second one only for a case that needs two users at once, closed when that case ends.
- Wait for a condition (`wait --text`, `tapir:wait_for`), never for a time: a `sleep` costs its full length even when the page was ready at once.
- A snapshot is text and cheap; a screenshot you open costs far more. Open an image only to judge how something looks.

## Boot and readiness

`ac:qa` boots the Target; `ac:qa-tester` never does. Read the Target kind and its start and ready instructions from the project's `CLAUDE.md`, `README` or `.ac/qa/learnings.md` first, and boot only when nothing already answers.

| Target kind | Boot | Ready when |
|---|---|---|
| URL server | the dev command from `CLAUDE.md` or `package.json`; a Flutter web build without Tapir: `flutter run -d web-server --web-port 8080` | `curl` returns HTTP 200 (loop below) |
| Project start script | the documented script | its documented ready line appears in `<run dir>/server.log`, or a documented health command exits 0 |
| Tapir session | `dart run tapir start ...` from the Tapir section below; it detaches, so the background wrapper below does not apply | `start` exits 0 and `dart run tapir status` prints `"alive":true` |
| Simulator or emulator | the documented launch command | the app is up on the device: its documented ready line appears in `server.log` (for example `flutter run`'s key-commands banner) or its process runs there; the device reporting booted (`xcrun simctl list devices booted`, `adb wait-for-device`) is only the precondition |
| Desktop app | the documented launch command | its process is up (`pgrep -f <name>`), or the documented ready line appears in `server.log` |

Boot with Bash `run_in_background` and `timeout: 7200000`, output to `<run dir>/server.log`, with no `nohup` and no trailing `&`. Claude Code stops a process the shell detaches that way a few minutes after the reply, while a background Bash call is kept for 30 minutes by default and up to 2 hours with an explicit `timeout`, in unattended sessions. Stop the process when the run ends; an emulator this run booted stops with `adb -s emulator-<port> emu kill`.

Probe readiness in one foreground Bash call with `timeout: 660000`, as a bounded `for` loop: 60 s by default, up to 600 s when the project documents a cold build. Never start the command with `sleep N`; Claude Code blocks a leading sleep, and a `for` loop does not trigger that block. For a URL server:

```bash
URL=http://127.0.0.1:8000
for i in $(seq 1 60); do
  [ "$(curl -s -o /dev/null -w '%{http_code}' "$URL")" = "200" ] && break
  sleep 1
done
[ "$(curl -s -o /dev/null -w '%{http_code}' "$URL")" = "200" ] || echo "app did not become ready"
```

For the other kinds, replace the `curl` test with the ready check from the table (`grep -q '<ready line>' server.log`, `pgrep -f <name>`, the health command) and raise the `seq` bound for a documented cold build.

Not ready within the bound is an environment failure: `could-not-run`, add the boot command and the last lines of `server.log` to the report, and add a bullet to `## Known gaps`.

## Viewports

Read the project's own breakpoints before choosing sizes: Tailwind `theme.screens` in `tailwind.config.*`, `--breakpoint-*` variables under `@theme` (Tailwind v4), or the `@media (min-width: ...)` and `(max-width: ...)` values in the main stylesheet. Test each breakpoint and one pixel below it. When the project defines none, use these four:

| Width x height | Role |
|---|---|
| 375x812 | phone, run with device emulation (the emulated device's own size is fine) |
| 768x1024 | tablet portrait |
| 1024x768 | tablet landscape, small laptop |
| 1440x900 | desktop |

Device emulation (user agent, touch, scale factor) and a bare resize are different tests: resize only changes the viewport, so only CSS media queries react. Use emulation for the phone size and resize for the rest: `set device "iPhone 15"` and `set viewport <w> <h>` with agent-browser, `open --device="iPhone 15"` and `page.setViewportSize` with playwright-cli. With Tapir see its Tester session and Responsive bullets.

## Tools

### Tapir

- How to drive the app is in the project's own `tapir` skill, `.claude/skills/tapir/`. Read its `references/cli-commands.md` (every command, its flags, output and exit codes) before the first command, and its `SKILL.md` when an action is refused, a ref goes stale or a result is unclear. `ac:qa` puts both absolute paths in `Tool`. This section holds only what a QA run adds, and it wins where the two differ: booting, stopping, windows and evidence. A project without the skill has `<command> --help` and https://anilcancakir.com/tapir/docs/llms.txt.
- The skill can be newer or older than the package the app runs, so `--help` decides whether a flag exists. One look at `dart run tapir tapir:tap --help` settles the driving flags: with `--find=<label>` there, act by label and skip the snapshot that only fetches a ref.
- CLI: `./bin/dowel` when the project has it, else `dart run tapir`, from the app's project root (the directory holding `pubspec.yaml`), about 0.4 s a command. The commands are the same; this section writes `dart run tapir`.
- Marker: `tapir` under `dependencies` in `pubspec.yaml` and `TapirPlugin.install()` in `lib/main.dart`. A `fluttersdk_dusk` entry instead is the predecessor package, which has no `tapir:*` commands: treat it as a Flutter app without Tapir, and add a `## Known gaps` bullet pointing at the migration guide (https://anilcancakir.com/tapir/docs/getting-started/migrating-from-fluttersdk-dusk.md).
- Tester session, the default: `dart run tapir tapir:resize_viewport --help` names `flutter-tester` when the packages support it. `start` alone proves nothing, because an older dowel starts the device too and then cannot size it.
  - `ac:qa` writes this to `<run dir>/qa-tapir`, `chmod +x`es it and names its absolute path in `Tool`. The session then has its own state file, so it never touches one the user has open for the same project: boot it even when another session of the app already answers, with no status check before it. Every Tapir command of the run goes through this file, also where this section writes `dart run tapir`:

    ```sh
    #!/bin/sh
    export DOWEL_STATE_FILE="<run dir>/tmp/tapir/state.json"
    cd "<app root>" && exec dart run tapir "$@"
    ```

  - Boot in one foreground Bash call with `timeout: 330000`: `mkdir -p "<run dir>/tmp/tapir"`, then `"<run dir>/qa-tapir" start --device=flutter-tester --vm-service-port=<free port> --timeout=240`. Then `"<run dir>/qa-tapir" status` has to show `"alive":true`: an app that dies in `main()` can leave `start` at exit 0. On exit 75, or with `"booting":true` there, repeat `"<run dir>/qa-tapir" tapir:get_routes` until it stops exiting 75. For a dead app or exit 1 read `"<run dir>/qa-tapir" logs`: `MissingPluginException`, or `Dart library '...' is not available on this platform` from web-only code, means that this app cannot start here, so boot another device as below; any other compile error would fail there too and is a finding.
  - Moving to another device: `"<run dir>/qa-tapir" stop`, then delete `qa-tapir` and take it out of `Tool`. Below dowel 1.2.0 a wrapper without its state file falls back to whichever app dowel started last, so a later `stop` through it could end the user's app.
  - After a fix: `"<run dir>/qa-tapir" hot-restart` for Dart code. A change to assets, `pubspec.yaml` or native code needs `stop`, the same `start`, the size again and a new lease.
  - Size: it starts at 800x600, so set one before the first snapshot. `tapir:device_profile --preset=pixel-8` (or `iphone-15-pro`, `desktop-1440`; `--list` has them all) sets the platform the app sees as well as the size, and a `tapir:resize_viewport --width=375 --height=812 --dpr=2` after it changes the size alone. Take a phone preset for the phone entry and `desktop-1440` for desktop widths, since Material lays out smaller controls on a desktop platform. The size stays, through a hot restart too, until the next one, so no `--hold`. A hot restart opens the app at 800x600 for a moment before the size returns, so an overflow of that size can be listed against yours. Run `sized <width> <height> [dpr]` (below) after every `fresh` and for every new size: it sets the size, prints and clears the list, and the reload reports again what overflows at that size. In its output an overflow does not count and any other error does.
  - Keyboard: under a desktop preset Tab does not leave a focused text field on this device, so walk the focus order under a phone preset, with `sized 1440 900` for the wide layout.
  - `MissingPluginException` during a case is the device, not the app: a case whose expected result needs that plugin is BLOCKED, as not covered; the others run, and the exception is no finding. The app runs with `FLUTTER_TEST=true`, so a branch on that variable behaves as in a test.
- Boot, any other device: first `dart run tapir status`. The session is this app's own only with `"alive":true` and a `projectRoot` equal to the app's root (`pwd -P` there), and then nothing is booted. `ownedByThisProject` is not enough: in a worktree inside the main checkout it is `true` for the main checkout's app, which runs other code. When the own session also shows `"booting":true`, never run `start` over it, because that orphans the app: repeat `dart run tapir tapir:get_routes` until it stops exiting 75 (still building); `status` alone never clears `booting`. Otherwise `ac:qa` runs `dart run tapir start --device=<id> --cdp-port=<port> --port=<port> --vm-service-port=<port> --timeout=240` in one foreground Bash call with `timeout: 540000`: with `--cdp-port` the wait applies twice, to the web server and to the VM Service.
  - Device: the one the user, `CLAUDE.md` or `.ac/qa/learnings.md` names, else `chrome` when the project has `web/`, else a booted simulator or the host desktop from `flutter devices`. `--cdp-port` is what makes web screenshots and the viewport commands work and it removes `tapir_evaluate`, so leave it off for a native device.
  - Window: read `dart run tapir start --help` first and add `--headless` (web) or `--background` (macOS) when it lists the flag. When it does not, a web start opens a Chrome window, so give it a headless one: write this to `<run dir>/tmp/chrome-headless`, `chmod +x` it and put `DOWEL_CHROME_BIN="<run dir>/tmp/chrome-headless"` before the `start` command. A session does not remember it: after a fix use `hot-restart`, and when only a full `restart` will do, give that command the same prefix.

    ```sh
    #!/bin/sh
    exec "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new --window-size=1440,900 --disable-features=MacAppCodeSignClone "$@"
    ```

    On Linux the binary is `google-chrome`. A web start without `--cdp-port` opens a window of its own, whatever the project's skill says about it, so do not use it. A macOS app without `--background` comes to the front once, at launch, so reuse a live session instead of starting another.
  - Ports: choose free ones (`lsof -nP -iTCP:<port> -sTCP:LISTEN`) rather than the defaults 3100 (web) and 8181 (VM service), which another session's app often holds; `--cdp-port` has no default. The session is keyed by the project root, so another project's session is not touched.
  - `start` detaches, prints `✓ vmServiceUri=...` and exits 0 once the session is recorded. On the `--cdp-port` branch a failure stops what it launched. On a native device a first build (CocoaPods, Gradle) that outlasts `--timeout` exits 75 with `flutter run` still building and `booting: true` recorded: that is not a failure, so repeat `dart run tapir tapir:get_routes` until it stops exiting 75. Either way set `STARTED_SERVER`, because `dart run tapir stop` has to end whatever `start` launched. A cold web build can pass the 90 s default, hence `--timeout`. `dart run tapir logs` prints the captured `flutter run` log (Tapir writes no `server.log`), which a could-not-run report quotes. Never boot with `--release`: the plugin is guarded by `!kReleaseMode` and a release build registers nothing.
- Stop: `dart run tapir stop` (`"<run dir>/qa-tapir" stop` for a tester session) ends `flutter run` with its app or Chrome and removes the session. The detached `flutter run` outlives the shell, so lease it as a crash net with `lease add --kind pid --pid <pid from dart run tapir status> --match flutter`. A sweep signals that pid alone (it is not a process group leader), so `frontend_server` and Chrome can survive it; a web session leases `chromePid` too (`--match remote-debugging-port`, not tried). Release the leases after `dart run tapir stop`.
- Existing suite: the project's own `flutter test` (`testing.command` in `CLAUDE.md`) as the regression case. Tapir has no suite of its own.
- Throwaway spec: none. A case is a few commands or one `dart run tapir tapir:run "<step>" "<step>"` batch (steps are verbs such as `tap --ref=q4`, and the last step's output is printed in full); a batch worth rerunning in the retest goes in `<run dir>/specs/<case id>.sh`.
- Preflight: `dart run tapir tapir:doctor` exits 0 with a `✓ Semantics tree forced on` row. Exit 1 means no `ext.tapir.*` is registered or the Semantics tree is off: one `dart run tapir hot-restart` and a second doctor run tell a missing `TapirPlugin.install()` from a stale session. A command that exits 75 right after a restart only needs a retry. When doctor warns that the page is hidden, stop here: see the already open session below. Then `dart run tapir tapir:snap` prints refs; that is the proof, because a doctor row that says `Skipped` still exits 0. A tester session whose preflight fails moves to another device. When a web app's Tapir fails preflight there, `ac:qa` (never the tester) falls back to agent-browser: it stops the session this run started with `dart run tapir stop`, then boots the build with `flutter run -d web-server`, so that Tapir's Chrome does not stay open, unused, beside the browser that tests.
- Evidence: `tapir:screenshot --output="<run dir>/evidence/<case-id>-<slug>.png"`, or the output of the acting command redirected into a `.txt`. `tapir:exceptions --since=<iso8601>` is cumulative, so note the time before the action.
- Fewer calls (each call is a turn):
  - Setup goes in one `tapir:run` batch. `resize_viewport`, `device_profile` and `doctor` do not run inside one.
  - Act and check in one call: `--snapshot=diff` on the action (after one unfiltered `tapir:snap` as its baseline), or the action and a `tapir:wait_for --text` behind it.
  - `--until=<text>` acts and waits in one command. Read `untilMatched`, and `alreadyPresent` where it is printed: a text that was there before the action proves nothing. Rely on its exit code only when `tapir:tap --help` lists `--find`; before that it exits 0 when the text never came.
- Fresh state: close overlays, go back to the start route, and only then `hot-restart`, because on a web session a restart keeps the route in the URL. With dowel 1.1.0 and older `hot-restart` returns before the restart happens, which takes seconds on a larger app, so wait for its line in the log: until then a snapshot shows the old state. Then poll with `tapir:snap`; a `wait_for` sent during the restart can get lost. In a script:

  ```bash
  T() { dart run tapir "$@" 2>&1; }      # tester session: T() { "<run dir>/qa-tapir" "$@" 2>&1; }
  ref() {     # the first match; a warning on stderr when the label is not unique
    T tapir:snap | grep -F -- "- $1" | sed -nE 's/.*\[ref=(e[0-9]+)\].*/\1/p' |
      awk -v l="$1" 'NR == 1 { print } END { if (NR > 1) print "AMBIGUOUS: " NR " x " l > "/dev/stderr" }'
  }
  restarts() { T logs | grep -c '^Restarted application'; }
  tap() { T tapir:tap --ref="$(ref "button \"$1\"")" --snapshot=diff; }      # with --find: T tapir:tap --find="$1" --snapshot=diff
  fill() { T tapir:fill --ref="$(ref "textbox \"$1\"")" --text="$2"; }
  fresh() {   # $1: a text only the untouched start page shows
    T tapir:reset_overlays > /dev/null
    for i in 1 2 3 4 5; do T tapir:get_routes | grep -qE '"(location|uri)": "/"' && break; T tapir:navigate_back > /dev/null; done
    T tapir:get_routes | grep -qE '"uri": "/[^"]' && T tapir:navigate --route=/ > /dev/null      # an app with a Router
    n=$(restarts); T hot-restart > /dev/null
    for i in $(seq 1 60); do [ "$(restarts)" -gt "$n" ] && break; done
    [ "$(restarts)" -gt "$n" ] || { echo "NOT RESTARTED"; return 1; }
    for i in $(seq 1 15); do T tapir:snap | grep -q "$1" && return 0; done
    echo "NOT FRESH"; return 1
  }
  sized() {   # tester session only
    T tapir:resize_viewport --width="$1" --height="$2" --dpr="${3:-1}" > /dev/null
    T tapir:exceptions --clear; T reload > /dev/null
  }
  fresh "Total: 30.00" && case_f01      # a case whose start failed does not run its steps
  ```

  Without a Router, `tapir:navigate --route=/` pushes a second copy of the start page instead of going back to the first. Leave the restart out when no Dart state has to go: one sometimes leaves the headless page drawing without end, which slows every later command.
- One browser on the app at a time (Chrome session): while a second browser has a Tapir session's URL open, every `tapir:*` command times out after about 11 s, and it works again once that browser is closed. So run the cases that need `qa-browser` together, after the Tapir cases, and `close` it before the next Tapir command. Never `open` or `reload` the tab Tapir drives through `--cdp`: that can cut its debug connection, and the app stops.
- Focus: a page in a headless Chrome, and a macOS app behind another one, may not hold the focus. Tap or `tapir:focus` the target before `tapir:press_key`. When no field shows focus at all, not even a plain text field after `tapir:focus`, or the key still has no effect, the case is BLOCKED instead of a missing ring or a dead key.
- A visible web session that was already open: run `dart run tapir tapir:doctor` before the first driving command and again at the start of each script, since the user may switch tabs. When it reports the page as hidden, the cases are BLOCKED, because `snap`, `tap`, `fill` and the other driving commands bring that tab to the front by themselves.
- Responsive in a Chrome session (a tester session sizes itself, see above): with `--cdp-port`, hold the size from inside the script that runs the cases, because the override ends with the command: `dart run tapir tapir:resize_viewport --width=768 --height=1024 --hold > /dev/null 2>&1 & h=$!`, then snapshot and screenshot, then `kill $h`. `tapir:resize_viewport --reset` clears it. `tapir:device_profile --preset=<name>` emulates a device only while its own command runs and leaves just the window size behind, so use `resize_viewport` for the cases and `--reset` after a profile. The app still sees a desktop browser there and lays out desktop-sized controls, which hid a real overflow at 375 px in a live check. So take the phone case of a web session in `qa-browser` after the Tapir cases: `set device "Pixel 9"`, `open <url>`, wait for a text, `set viewport 375 812`, then read `console` for `overflowed` and take the screenshot. A native device has no viewport command: one responsive case per device.
- Reading the output:
  - A `✓` line is dispatch, not effect: judge by the `--snapshot=diff` output or a new snapshot. Read the versions in `pubspec.lock`: below tapir 1.1.0 or dowel 1.0.5, take a separate `tapir:snap` after every action, because there an unknown ref on a web session prints `✓ Tapped e99` and exits 0 (https://github.com/anilcancakir/tapir/issues/94) and `(no observable change)` can follow a tap that opened a dialog (https://github.com/anilcancakir/tapir/issues/95). A case that expects no change (a forbidden or disabled control) needs proof that the action reached the widget: a ref from the latest snapshot and no `not_found` in the `--json` body, else the case is BLOCKED.
  - A snapshot starts with `⚠ N render error(s) captured` when the screen threw; `tapir:exceptions` has the detail, and it is a finding, except what the Tester session bullet rules out.

### agent-browser

The default for every web page that is not a Flutter app with Tapir. One small native client talks to a headless browser that stays open for the run, so a command costs milliseconds.

- Marker: `command -v agent-browser` succeeds. When it is missing, use the playwright-cli fallback and add a `## Known gaps` bullet naming `npm i -g agent-browser`; do not install it.
- Prepare (`ac:qa` does this once): `sh "<this skill's directory>/scripts/agent-browser-setup.sh" "<run dir>" <run id>`. It writes the wrapper `<run dir>/qa-browser`, which pins this run's session and a headless config, and prints which browser it will start: `chrome-headless-shell` when Playwright has downloaded one (about a quarter of full Chrome's memory on a plain page), else the installed Chrome, headless as well. Exit 2 means agent-browser is missing. A browser nobody closed stops by itself after ten idle minutes, so it needs no lease.
- Call the wrapper by its full, quoted path every time. A variable set in one Bash call is empty in the next, and an empty `$b open <url>` is the macOS `open` command, which puts the page in the user's own browser.
- Preflight: `"<run dir>/qa-browser" open <url>` prints the page title, then `"<run dir>/qa-browser" snapshot -i` prints refs. A failure falls back to playwright-cli.
- Commands, each written after the wrapper path:

  ```text
  open <url>
  snapshot                                 all text and controls with refs; -s "#main" for one part, -i for headings and controls only
  find label "Email" fill "qa@example.com"
  find role button click --name "Save" --exact
  click @e3                                the same by ref
  wait --text "Saved"                      also --url "**/dashboard", --fn "<js condition>", --load networkidle, or a selector; exits 1 after 8 s
  get text "#count"
  press Tab                                then: eval "document.activeElement.outerHTML"
  eval "document.documentElement.scrollWidth - document.documentElement.clientWidth"    above 0 is horizontal overflow
  set viewport 768 1024                    a breakpoint
  set device "iPhone 15"                   the phone: touch, mobile user agent, scale factor
  set media dark
  a11y --tags wcag2aa                      contrast and labels, measured rather than judged from an image
  errors                                   uncaught exceptions
  console
  network requests --filter /api/
  cookies --json                           httpOnly, secure and sameSite; redact the values
  dialog accept                            or dialog dismiss: a confirm() or prompt() blocks every other command until then
  screenshot --full "<run dir>/evidence/<case-id>-<slug>.png"
  ```

- One call for several steps: `batch --bail` stops at the first failing step and exits 1. Pass each step as one quoted argument. The batch strips one level of quotes, so an `eval` needs its own: `"eval \"document.querySelector('#count').textContent\""`.
- The check after an action: put `wait --text` for the expected text, then `get text` or `snapshot`, right behind the action in the same batch, once per action under test. When nothing should happen, use `wait --load networkidle` and then `snapshot`. Do not judge by `--observe`: it lists headings and controls, so it answers `unchanged` when only a message or a count changed, and in a batch it reports the last action alone.

  ```bash
  "<run dir>/qa-browser" batch --bail "open <url>" "wait --text \"Sign in\"" "find label Email fill nobody" "find role button click --name \"Sign in\"" "wait --text \"Enter a valid e-mail\"" "snapshot"
  ```

- Many cases in one call: a script file run with `bash`, one block per case, each starting fresh and printing its ID and what it saw right after the action under test.

  ```bash
  b="<run dir>/qa-browser"; ev="<run dir>/evidence"
  fresh() {
    "$b" close > /dev/null 2>&1
    "$b" state load "<run dir>/tmp/state.json" > /dev/null || echo "SIGN-IN NOT RESTORED"
    "$b" open "$1" > /dev/null
  }
  echo "## F-01 add a task"; fresh <url>
  "$b" batch --bail "find label Title fill Zed" "find role button click --name Add --exact" "wait --text Zed" "get text #count" | tee "$ev/F-01-add.txt"
  echo "## F-02 a task survives a reload"; fresh <url>
  "$b" batch --bail "find label Title fill Yan" "find role button click --name Add --exact" "wait --text Yan" "reload" "wait --text Yan" | tee "$ev/F-02-reload.txt"
  ```

- Breakpoints: all sizes of a page fit in one batch, with `set viewport`, the overflow `eval` and `screenshot` for each.
- Phone: `set device`, then `open` or `reload` the page, because touch starts with the next navigation. The device's own width (393 for "iPhone 15") is the phone case; as its last step `set viewport 375 812` and run the overflow `eval` once more, because a narrower phone can overflow where 393 fits. That call drops touch and the scale factor but keeps the phone's user agent, so `close` before the next size.
- Fresh state per case: `close`, then `open <url>` starts with no cookies and no storage. To sign in once, run `state save "<run dir>/tmp/state.json"` after the login and `state load "<run dir>/tmp/state.json"` before `open` in each case that needs it. The file holds session cookies, so delete it before the report.
- Two users at once: `S=b "<run dir>/qa-browser" open <url>` drives a second, separate browser. Close it with `S=b "<run dir>/qa-browser" close`.
- A Flutter web build without Tapir is one canvas until its semantics are on: click `flt-semantics-placeholder` first (seen with playwright-cli, not tried here).
- Cleanup: `"<run dir>/qa-browser" close` at the end of every run, a failed one included. Never `close --all`: it reaches the sessions of other runs.
- More: `agent-browser skills get core` prints the tool's own guide, matched to the installed version.

### playwright-cli fallback

For a web target when agent-browser is missing or fails preflight, and for a case it cannot express.

- Marker: `command -v playwright-cli` succeeds; otherwise `npx @playwright/cli` (a project with `playwright` installed locally can also use `npx playwright cli`). Neither available is `could-not-run`.
- Prepare: write `<run dir>/playwright.json`. Name the channel, because a user config in `~/.playwright/` can set full Chrome.

  ```json
  {"browser": {"browserName": "chromium", "launchOptions": {"channel": "chromium-headless-shell"}}, "codegen": "none"}
  ```

- Every command starts a Node process, about half a second of CPU, so put a whole case in one script under `<run dir>/specs/` and run it in one call:

  ```bash
  playwright-cli -s=<run id> open --config="<run dir>/playwright.json" <url>      # phone case: add --device="iPhone 15"
  playwright-cli -s=<run id> --raw run-code --filename="<run dir>/specs/<case-id>.js"
  playwright-cli -s=<run id> snapshot --filename="<run dir>/evidence/<case-id>-<slug>.yaml"
  playwright-cli -s=<run id> close                       # last command of the run
  ```

  ```js
  async page => {
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.getByLabel('Name').fill('Zed');
    await page.getByRole('button', { name: 'Add', exact: true }).click();
    await page.getByText('Added Zed').waitFor();
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.screenshot({ path: '<run dir>/evidence/<case-id>-<slug>.png' });
    return { overflow: await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), errors };
  }
  ```

  Wait with `waitFor`, `waitForURL` or `waitForResponse`, not `waitForTimeout`. The default place for files is `.playwright-cli/` in the working directory, so pass a path.
- Preflight (run by `ac:qa` in its Prepare phase, never by `ac:qa-tester`, which installs nothing): `playwright-cli --help` exits 0, then the `open` above returns the page title. A missing browser is installed once with `playwright-cli install-browser chromium --only-shell`; if that fails, `could-not-run`.
- Cleanup: `playwright-cli -s=<run id> close` at the end of every run, including after a failure. `close-all` and `kill-all` reach other runs' sessions and the user's own, so leave them alone.

### Project suites

A browser suite the project ships runs once, as the regression case, in its own headless mode. New cases are not written in it. Scope it to the changed area when the suite takes a filter or a path. Read `testing.quirks` in the project's `CLAUDE.md` first, for the environment variables the suite needs. A preflight that fails makes that one case SKIPPED with the reason, not the run.

| Suite | Marker | Run | Before it runs |
|---|---|---|---|
| Playwright Test | `playwright.config.*` or `@playwright/test` in `package.json` | `npx playwright test` | `npx playwright test --list` exits 0; the config's `webServer` usually starts the app |
| Cypress | `cypress.config.*` or `cypress` in `package.json` | `npx cypress run` | `npx cypress verify` exits 0; it does not start the app |
| Laravel Dusk | `laravel/dusk` in `composer.json` and `tests/Browser/` | `php artisan dusk` | the checks below |
| Pest browser | `pestphp/pest-plugin-browser` in `composer.json` | `./vendor/bin/pest tests/Browser` | `npx playwright --version` exits 0 |
| Flutter integration_test | `integration_test` under `dev_dependencies` and an `integration_test/` directory | `flutter test integration_test -d <device id>` | the device is in `flutter devices`; on a desktop device it opens the app window, so there the case is SKIPPED unless the user asked for that suite. On a `flutter-tester` run the suite is SKIPPED on the same terms, because it would need a second device. That command refuses a web device: there it is `flutter drive --driver=test_driver/integration_test.dart --target=integration_test/<name>_test.dart -d web-server` with ChromeDriver on port 4444 |

Dusk needs all of these:

- A server on the exact host and port `APP_URL` names (`php artisan serve --no-reload --port=8000`); Dusk starts none (https://laravel.com/docs/12.x/dusk).
- Chrome and ChromeDriver on one major version: `php artisan dusk:chrome-driver --detect`.
- A test environment without `RefreshDatabase` and without an `:memory:` SQLite database, because the browser and the test are separate processes.
- No leftover `.env.dusk.*` swap: Dusk copies `.env.dusk.<env>` over `.env`, and a crashed run leaves the copy behind. If `.env` differs from what the project's docs expect, report it and stop; do not repair it.

### Unit runners only

- Marker: a test runner is present (`package.json` `test` script, `vitest.config.*`, `jest.config.*`, `bun` tests, `pytest.ini`, `go test`, `phpunit.xml`, `cargo test`) and the project has no UI. Prefer the `testing: {command, single, quirks}` values in `CLAUDE.md` (the shape `/ac:init-project` writes) over re-deriving them.
- Boot: none for a library or CLI.
- Existing suite: `testing.command`, falling back to the detected test command. Run it first as the regression case.
- Throwaway spec: write the file under `<run dir>/specs/` and run it with the `testing.single` form for one file. Whether the runner discovers files outside its configured roots varies; if it reports no tests found, run the case as a shell command against the CLI or function entry point instead and record the output as evidence.
- Preflight: the test command exits 0 on the unchanged suite or its failures are recorded as pre-existing before any case runs.

### Static site

- Marker: no server code and no runner; an `index.html` at the root, or a build output directory (`dist/`, `public/`, `_site/`, `build/`) from a static generator (Astro, Eleventy, Hugo, Jekyll).
- Boot: build first if the generator's build command is in `package.json` or `CLAUDE.md`, then `ac:qa` serves the output over HTTP: `python3 -m http.server 8080 --directory <output dir>`, then runs the readiness probe. Do not open `file://` URLs: root-relative links and fetches break there and produce false failures.
- Preflight: the output directory exists and contains the page under test.
