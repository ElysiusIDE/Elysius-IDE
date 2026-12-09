# Elysius IDE

Elysius IDE is a desktop IDE built as a workstation: It runs as a small operating system of floating windows: editors, terminals, monitors, network tools, Git, databases, a debugger and security scanners. You arrange them however you like across four virtual workspaces.

Everything is real: shells run in a real PTY, monitors read live kernel data, Git uses your Git binary, the debugger speaks the Chrome DevTools Protocol to Node, and the audits run on your project locally. It also has built-in **AI coding agents**: chat with one agent, or run a team where an orchestrator plans the work, hands tasks to worker agents and reviews every result before merging it. They run on the subscriptions you already have (Claude, ChatGPT, GitHub Copilot) or on an API key. Everything else needs no cloud services or accounts.

## Install & run

You need **Node.js 20.17+** and **git**. These are optional but recommended: `ripgrep` (fast search) and an OpenSSH client (`ssh`, which Windows 10/11 already includes).

```bash
npm install      # Electron, Monaco, xterm.js, node-pty…  (no git-hosted packages, no rebuild step)
npm start        # launch Elysius IDE
npm run dev      # launch with DevTools detached
npm run test:backend   # exercise every backend service against your real OS (plain Node)
npm run test:agents    # agent sandboxes, tools, CLI parsers and a full team run with a scripted model (offline)
npm run test:debug     # Python/C/C++/Rust/Go/C# debugging against the tools installed (skips the missing ones)
npm run test:p2p       # internet collaboration: join with only the code (needs internet)
npm run test:tailscale # live sessions over an installed Tailscale (offline, no second machine needed)
npm run test:funnel    # live sessions through the built-in Tailscale, with a stand-in helper
npm run build:tsnet    # build the Tailscale helper into main/bin (needs Go from go.dev/dl)
npm run dist     # build installers with electron-builder (fetched on demand via npx)
```

Terminals use **node-pty 1.1**, which is built on N-API. On **Windows and macOS** it installs from prebuilt binaries that work in Electron without a rebuild. On **Linux** it compiles once with the usual toolchain (`build-essential`, `python3`). If it can't install, Elysius IDE still runs: Linux and macOS fall back to the system `script` utility, which gives a real PTY that can't resize live, and Windows falls back to plain pipes. The taskbar shows `pty:native` or `pty:bridge`.

If a previous `npm install` failed partway, delete `node_modules` and `package-lock.json` first.

For the intended look, install a programming font such as **JetBrains Mono**, Fira Code or Cascadia Code. Elysius IDE picks the first one it finds.

## Install on Windows

Run **Elysius-IDE-Setup-1.0.0.exe**. It installs for your user only (no administrator rights), adds a Start menu entry and a desktop shortcut, and starts the app. Windows may show a SmartScreen warning because the installer is not code-signed yet: choose *More info*, then *Run anyway*.

To build it yourself:

```bash
npm install
npm run dist        # dist/Elysius-IDE-Setup-<version>.exe (about 100 MB)
npm run dist:dir    # the same app unpacked, in dist/win-unpacked (for testing)
npm run icon        # redraws build/icon.png and build/icon.ico
```

The package holds only what Windows x64 uses: other platforms' native files, sources and maps are left out, and the English and Greek Chromium locales are kept. It starts faster than `npm start` because the heavy internet-collaboration library loads only when a session starts.

**Slow computers.** On a PC with 4 GB of memory or less (or two processor cores or fewer) the first launch turns on **Light mode**: no animations, glow, minimap or start-up screen, and slower background polling. You can switch it any time in **Settings → Windows**, and turn graphics-card drawing off under **Settings → Graphics**.

## The window system

| Action | How |
|---|---|
| Move / raise | drag the title bar · click anywhere in a window |
| Pan the desktop | the desktop is an endless 2D canvas: hold the right mouse button on empty space and drag (or middle-drag, or scroll; Shift+scroll goes sideways) to move around it. Each workspace remembers where you were |
| Carry a window far away | hold **Alt** while dragging it against a screen edge and the canvas scrolls along |
| Move between windows | **Ctrl+Shift+A / D** jump to the nearest window on the left / right, **Ctrl+Shift+W / S** above / below (wrapping around at the end). The window you land on is centred, as it is when you pick one with Ctrl+Tab, Ctrl+1…9, Alt+letter, the taskbar or the dock. Clicking a window never moves the view. These work wherever the keyboard is, including inside web apps and desktop programs running in Elysius IDE (Ctrl+Shift+S stays *Save as* in the editor) |
| Free look | **Ctrl+Shift+F** takes the focus off every window. Windows stuck to the screen edges (snapped or maximized) become ordinary windows on the plane, and desktop programs hide while you look around. Then right-drag anywhere to move around the plane and use the **mouse wheel to zoom** (down to 10%; over windows too) to see everything. Click a window to zoom back into it, or press Esc / Ctrl+Shift+F to return to 100% |
| Find your way back | **Ctrl+Alt+Home** returns to the start · **Ctrl+Alt+Shift+arrows** pan by a screen · focusing a window from the taskbar or Ctrl+Tab brings it into view. Snapped and maximized windows stay pinned to the screen. Turn the canvas off in Settings |
| Resize | drag any edge or corner (live size readout) |
| Snap | drag to an edge (half), a corner (quarter) or the top (maximize). Hold **Alt** to disable snapping and magnets |
| Magnetic alignment | windows snap to each other's edges (cyan guides). Set the threshold in Settings |
| Keyboard snap | **Win+←/→/↑/↓**: halves → quarters, ↑ maximize, ↓ restore/minimize. **Ctrl+Alt+arrows** do the same (and are the keys to use outside Windows) |
| Switch windows | **Ctrl+Tab** (hold Ctrl, tap Tab, release to switch; **Ctrl+Shift+Tab** goes back) |
| Close window | **Ctrl+W** (unsaved files still ask first) |
| Jump to a window | **Ctrl+1…9** focuses that window of the current workspace (the numbers are on the taskbar) |
| Duplicate window | title right-click → Duplicate window, or the palette |
| Close all but the code | **Ctrl+Alt+C** closes every window on the workspace except the editor(s). Running terminals are ended |
| Full screen window | title right-click → Full screen, or the palette: the focused window covers the whole screen |
| Always on top | pin button or title right-click (amber frame) |
| Pop out | the ⧉ button next to minimize opens the window as its **own window**, outside Elysius IDE. It keeps working when you close the main Elysius IDE window. Its ⇲ button puts it back (reopening Elysius IDE if needed). Terminals start a fresh shell when popped out; desktop programs can't be popped out |
| Keyboard only | Dialogs: **←/→** pick a button, **Enter** presses it, the underlined letter presses that button (e.g. **S**ave / **D**on't save / **C**ancel), **Esc** cancels. Menus: **↑/↓** move, **Enter** runs, a letter jumps to an item. **F10** (or tapping **Alt**) opens the top bar, where **←/→** switch menus. **Shift+F10** or the menu key opens the focused window's menu. Launcher tiles move with the arrow keys |
| Minimize / maximize / close | title buttons · double-click title · middle-click title or taskbar to close |
| Multiple instances | every tool can be opened many times (Shift+click a dock icon, or "Duplicate window") |
| Workspaces | **Ctrl+Alt+1–9** switch · **Ctrl+Alt+Shift+1–9** move the focused window · see below |
| Arrange | **Ctrl+Alt+T** tile · cascade · **Ctrl+Alt+D** show desktop · **Ctrl+Tab** cycle |
| Layouts | **Ctrl+Alt+L** saves every window on all workspaces, including open files, terminal folders and tool state. Restore from the LAYOUT menu, or use a preset (Dev station, Recon/ops, Debug bay, API lab, Security sweep, Architecture) |

The session (project, windows, positions, states) is saved automatically and restored on launch.

### Workspaces with their own folders

Each workspace has a name, its own windows and **its own folder**. Switching workspace also switches the project: the explorer, **Ctrl+N** (new file), new terminals, search and Git work in that folder.

- **New:** the **+** next to the workspace numbers. Name it, then let Elysius IDE create a folder (`Elysius IDE Workspaces/<name>` in your home folder) or pick an existing one. It opens with an explorer, editor and terminal.
- **Rename, change folder, delete:** right-click a workspace number (or click its name). Deleting a workspace never deletes its folder or files.
- **Ctrl+O** on a workspace changes that workspace's folder. Up to 9 workspaces.
- A Git repository rooted at your home folder is ignored for folders inside it.

## Boards

A **board** is a screen-sized frame on the endless desktop: a screen you set up once and keep. Press **Ctrl+Alt+B** (or **+ board** at the bottom) for an empty one, or **Ctrl+Alt+Shift+B** to turn the windows you see into a board.

- Tools you open while on a board, and windows you drag onto it, **belong to it**. Snapping, maximizing and tiling work relative to the board, so panning or free look never pulls them apart.
- Drag a window off a board to take it out.
- Jump between boards with the bar at the bottom, **Ctrl+Alt+PageDown / PageUp**, or by clicking a board (or one of its windows) in free look. Focusing a window on another board takes you to that board.
- Drag a board by its name tab to move it, windows and all. Double-click the tab to rename; right-click for tile and delete. Deleting a board leaves its windows open.
- Boards are saved per workspace with your session and saved layouts. They need the endless canvas (Settings).

## Running programs (F5, like Visual Studio)

| Key | Action |
|---|---|
| **F5** | Start: debugs JavaScript files in the Debugger; any other language runs in the **Run** terminal. While debugging, F5 continues or pauses |
| **Ctrl+F5** | Start without debugging |
| **Shift+F5** | Stop (ends the debug session, or sends Ctrl+C to the Run terminal) |
| **Ctrl+Shift+F5** | Restart |
| **F10 / F11 / Shift+F11** | Step over / into / out (while paused) |

F5 saves every modified file first, then runs the file open in the active editor. It picks the command from the extension: Python, Node, TypeScript (via `tsx`), Go (`go run`, or `go run .` inside a module), Rust (`cargo run` inside a crate, otherwise `rustc`), C/C++ (`gcc`/`g++` then the binary), C# (`dotnet run --project` with the nearest `.csproj`, otherwise `dotnet run file.cs`), F#, Java, Kotlin, Ruby, PHP, Lua, Perl, R, Julia, Swift, Dart, Zig, Elixir, Haskell, Bash, PowerShell and batch. HTML opens in your browser. The compiler or interpreter has to be installed and on your PATH.

Programs run in a single reusable **Run** terminal, so input prompts (`input()`, `Console.ReadLine()`…) work, and the exit code is printed at the end. To make F5 always run the same thing, like a Visual Studio startup project, use **RUN → Set project run command…** (for example `npm run dev` or `dotnet run`). It's saved per project. The ▶ button in each editor's tab bar does the same, and right-clicking it shows the other options.

## AI agents

Two windows in the dock (robot and team icons), both working on the open project.

**Agent** is a chat with one coding agent. Ask it to build, fix or explain something. It reads your code, edits files and shows every tool call as it works. The file open in the editor is passed along as context (untick *active file* to stop that).

**Agent Team** is for bigger jobs. Describe the goal and pick an **orchestrator** and one or more **workers** (each can use a different account). Then:

1. The orchestrator studies the code (read-only) and writes a plan: tasks, each assigned to a worker. You can edit, drop or reassign tasks before approving.
2. Each worker does its task in **its own git worktree and branch** (`elysius/orch-…`), so parallel workers never touch each other's files or your checkout.
3. While agents work, a **Live** window opens next to them. It shows the file being edited as a live diff (before → now, scrolling to the newest change), every file touched so far, and the commands they run. It follows the agent from file to file; untick *follow* to stay on one file. The solo Agent has a **live** toggle for it.
4. The orchestrator reviews each result against the task. If something's wrong, it sends the worker precise feedback and the worker fixes it (up to the number of review rounds you set).
5. Approved work is merged into an integration branch. If merges conflict, the orchestrator resolves them.
6. You get the combined changes as a diff and accept or reject them file by file (or pick *apply automatically*). **Discard run** / **clean up** deletes the run's worktrees and branches.

### Accounts

Open **Settings → AI agents** (or *accounts* in either window).

| Provider | Uses | Set up |
|---|---|---|
| **Claude Code** | your Claude Pro / Max / Team subscription | `npm install -g @anthropic-ai/claude-code`, then **Sign in…** |
| **OpenAI Codex** | your ChatGPT Plus / Pro / Team account | `npm install -g @openai/codex`, then **Sign in…** (`codex login`) |
| **GitHub Copilot** | your Copilot subscription | `npm install -g @github/copilot`, then **Sign in…** (`copilot login`) |
| **Claude API** | an Anthropic API key (pay per token) | **Add key…** (default model `claude-opus-5-5`) |
| **OpenAI API** | an OpenAI key, or any OpenAI-compatible server (Azure, OpenRouter, Ollama…) | **Add key…**, optional base URL |

Subscriptions have no public API, so Elysius IDE drives each vendor's own command-line agent in headless mode, signed in with your account. Your credentials stay with that CLI. API keys are encrypted with the OS keychain (Electron `safeStorage`) and never reach the renderer. If no keychain is available, they're kept in memory for the session only.

### Safety controls (per agent)

- **review changes** (default): the agent works in a sandbox. For git projects that's a worktree of a snapshot of your current files, uncommitted and untracked ones included, made without touching your index or branch. For other folders it's a private copy. Its edits come back as proposed changes. If you edited a file after the agent started, accepting it asks before overwriting.
- **edit directly**: the agent writes to the project folder itself. Review the result in the Git window.
- **commands**: *never*, *ask me* (API agents stop and ask before each shell command: **Allow**, **Allow all** for the rest of the conversation, or **Deny**) or *allow all*. CLI agents run headless and can't stop to ask, so for them it's off or on. Codex runs commands inside its own OS sandbox either way.

`node_modules`, `.venv` and `venv` are linked into sandboxes so agents can build and test, and they're never proposed as changes.

## Web apps

Open **Web App** from the dock (the window-with-play-button icon), the desktop right-click menu, or the palette (`Web app: YouTube`, `Web app: Spotify`…). Pick a site or type an address. The start page lists your own sites first, then common ones, plus a field for a local server port. Shift+click opens a site in a new window. The **Code + video** preset puts an editor and a web app side by side.

Each web app is an isolated browser view: its own persistent session (separate from the IDE), no access to Node or your files, sandboxed, and only http(s) pages. Camera, microphone, location and notifications are refused. Elysius IDE shortcuts (Ctrl+Tab, Ctrl+W, Ctrl+Shift+P, Ctrl+Alt+…) keep working while a web app has focus. Audio keeps playing when the window is minimized, on another workspace or scrolled off the canvas; the taskbar shows ♪ while it plays.

## Open with Elysius IDE

On first launch Elysius IDE asks whether to add **Open with Elysius IDE** to Explorer. You can also do it later in **Settings → Windows Explorer** (or the palette: *Add “Open with Elysius IDE”…*). It goes on the right-click menu of files, folders and folder backgrounds, and into the **Open with** list for common source and text files. On Windows 11 the menu entry is under **Show more options**. It is stored for your Windows user only (no administrator rights), and **Remove** takes it out again. Each person who uses the app adds it on their own computer. If Elysius IDE moves, it repairs the entry the next time it starts.

What happens to what you open:

- **folders** open as the project
- **scripts and text files** (`.py`, `.js`, `.ps1`, `.bat`, `.json`…) open in the editor, ready for **F5**
- **programs and shortcuts** (`.exe`, `.lnk`) run inside Elysius as a Desktop App window
- **anything else** opens in its usual program, inside Elysius when possible

If Elysius IDE is already running, the file goes to that window: no second copy starts. The same works from a terminal: `electron . <path>` in development, or `"Elysius IDE.exe" <path>` when installed.

## Desktop apps

Open **Desktop App** from the dock (the monitor icon), the desktop right-click menu or the palette to run any program inside a Elysius IDE window: Spotify, Photoshop, Excel, a game launcher, another editor. Pick it from **Installed apps** (your Start Menu, with icons), bring in a window that's already open from **Open windows**, or use **Browse…** for any program or file (a file opens in its usual program). The program then behaves like a Elysius IDE window: drag, snap, resize, pan with the canvas, minimize, switch workspaces. Other windows, menus and dialogs show on top of it.

- **Release to desktop** gives the program its own window back, where it was. Closing the Elysius IDE window does the same, and so does quitting or reloading Elysius IDE, so a program is never closed behind your back. **Close app** asks the program to quit (it may ask to save).
- How it works (Windows): the program starts normally. Elysius IDE finds the window it opens, removes its title bar and makes it an *owned* window of Elysius IDE, positioned and clipped to the frame every frame. It uses Win32 through the `koffi` FFI module.
- Limits: Microsoft Store apps draw through a system frame and stay on the desktop. Programs running as administrator can only be brought in when Elysius IDE also runs as administrator. Elysius IDE shortcuts don't reach a program while it has the keyboard, so click a Elysius IDE window first. Embedding is Windows-only. On macOS and Linux, **Browse…** opens things in their own windows.

## Live collaboration (pair programming)

Two or more people (up to 9) can edit the same file at the same time, each seeing the others' cursors and selections in their own colour with a name tag.

1. **Host:** open **Live Session** from the dock (the people icon) or the palette, then click **START SESSION**. Elysius IDE shows a session code (`XXXX-XXXX-XXXX-XXXX`). **COPY INVITE** copies it, ready to send. Once the window says *Online*, people can join from anywhere.
2. **Join:** in your own Elysius IDE, open Live Session, paste the whole invite and click **Join**. The invite fills in both the code and the **Link** box; you can also type the host's link (it ends in `.ts.net`) there yourself. On the same network, **Find on network** works too.
3. **Share files:** whoever owns a file shares it: **SHARE CURRENT FILE**, right-click a tab → *Share in live session*, or right-click it in the explorer. Everyone else clicks **OPEN** and edits along.
4. **Save:** the file stays on its owner's disk. Ctrl+S from anyone saves it there. Chat lives in the Live Session window.

How it works:
- **Sync:** operational transformation (`renderer/js/shared/ot.js`, the same family of algorithm as Google Docs). The host orders all edits, so everyone converges to identical text even when typing in the same spot at the same time.
- **Connection:** peer-to-peer over the internet using [Hyperswarm](https://github.com/holepunchto/hyperswarm). The code is turned (scrypt, separate salt) into an anonymous 32-byte topic. The host announces that topic on the public Hyperswarm DHT and guests look it up. The DHT then punches a hole through both routers, so the computers connect directly with no server in between. The DHT's public bootstrap nodes only help peers find each other; they never see the code, the key or your files. On the same network, a direct TCP connection (port 7457) is tried in parallel and whichever connects first wins. When a direct link isn't possible, Elysius IDE falls back to the **relay** (below). Announcing usually takes a few seconds, sometimes up to ~20.
- **Encryption:** the session code is never sent. Both sides derive an AES-256-GCM key from it with scrypt, so all traffic, including your code, is encrypted and authenticated. A connection with the wrong code can't read or send anything; it's rejected and logged to the event stream, and an address is locked out for a minute after 5 failed attempts. Each new session gets a fresh 80-bit code.
- **Built-in Tailscale (nothing to install):** Elysius IDE includes a small Tailscale helper. When the **host** starts a session, the Tailscale sign-in page opens in the browser (a free account is enough). The first time, a second page opens with one **Enable** button, which switches on public access (HTTPS and Funnel) for the account. There are no settings to find, and later sessions need neither step. The session then gets a public `elysius-<pc>.<tailnet>.ts.net` address. **Guests install nothing and need no account:** they paste the invite and click Join. Traffic travels through Tailscale's Funnel servers over TLS and is also encrypted with the session code, so only people with the code can join. Joining with the code alone (without the invite's link) works over peer-to-peer or an installed Tailscale.
- **Installed Tailscale (optional):** if Tailscale is installed on both computers and they share a tailnet, a guest finds the host with just the code.
- **Ending:** if the host ends the session, guests keep their open shared files as local copies they can *Save As*.

## Tools

- **Editor** (Monaco): tabs, split groups (Ctrl+\\, drag tabs between groups or windows), IntelliSense for JS/TS/JSON/CSS/HTML, word-based completion everywhere, shared models across all editor windows, external-change detection with conflict warning, breakpoints (gutter/F9), optional autosave. Rename a file or change its extension with **F2** or by double-clicking its tab. **Ctrl+F4** closes a tab and **Ctrl+PgUp/PgDn** switch tabs. **Ctrl+F** finds and **Ctrl+H** replaces; **Ctrl+N** makes a new file.
- **Terminal** (xterm.js + node-pty): real shells, 256-colour/truecolor, scrollback search (right-click → Find), clickable links, copy/paste (Ctrl+Shift+C/V). The working directory is tracked so layouts reopen terminals in the right folder.
- **Explorer**: lazy tree, git status colours, create/rename/duplicate/trash (to the system trash), open-with menus, keyboard navigation.
- **Search**: project-wide search powered by ripgrep (built-in fallback). Supports regex, case and whole-word options, include/exclude globs, and replace-all with confirmation.
- **Git**: stage, unstage, discard, commit/amend, inline diffs, side-by-side Monaco diff, ASCII graph log with commit inspection, branches/checkout, fetch, pull (ff-only), push (auto-sets upstream), stash.
- **Debugger**: **JavaScript** (Node via `--inspect-brk` and CDP), **Python** (debugpy), **C / C++ / Rust** (lldb-dap, or gdb 14+; the file is compiled with debug info first, or built with cargo), **Go** (Delve) and **C#** (netcoredbg, after `dotnet build`). The others speak the Debug Adapter Protocol, so they get the same window: breakpoints, continue/pause/step over/into/out (F5/F10/F11), call stack, expandable variables, and evaluation in the selected frame. If a debugger is missing, Elysius IDE says exactly what to install. For Python it uses whichever installed interpreter has debugpy (`python -m pip install debugpy`).
- **Preview**: your project running beside the code. It uses your dev server when one is running (Vite, Next, React, Angular, Flask…; ports 5173, 3000, 8080, 4200, 8000…), otherwise it serves the project folder itself on 127.0.0.1. It **reloads when you save**, can show the page at phone, tablet or laptop widths, shows console errors, and has dev tools.
- **Test Runner**: auto-detects jest, vitest, mocha, node:test, pytest, unittest, cargo and go. Shows a live pass/fail/skip count, failure list and run history, with an optional watch mode.
- **Build Monitor**: detects npm/pnpm/yarn scripts, Makefile targets, cargo, go, python and docker tasks. Runs several at once with timing, error/warning counts and stop/rerun.
- **API Tester**: all common methods, params↔URL sync, headers, JSON/text/form bodies, bearer/basic auth, `{{env}}` variables, history, saved requests, copy as cURL. Requests run from the main process, so CORS doesn't apply.
- **Database**: SQLite (native `node:sqlite`, `sql.js` fallback), PostgreSQL and MySQL/MariaDB. Schema browser, Monaco SQL editor with table/column completion, result grid, CSV/JSON copy. Destructive statements ask for confirmation, and passwords are never written to disk.
- **SSH**: profiles (port, identity file, ProxyJump, L/R/D forwards) plus import from `~/.ssh/config`. Sessions run the system OpenSSH client in a PTY, so your keys, agent and known_hosts apply.
- **System Monitor**: total and per-core CPU, memory/swap, disk I/O, network throughput, filesystems, load, uptime, temperature, and a process list (filter, sort by CPU/memory, top 8–40). End a process with its ✕ button, the Delete key or a right-click; Shift+Delete or *End process tree* also ends its child processes.
- **Network**: per-interface traffic graphs, every socket with its owning process, listening ports (one click to open them in the API tester or probe them), interfaces.
- **Processes**: live CPU% (computed from /proc deltas on Linux), sortable, filterable, tree view, details (exe, cwd, fds, I/O), signals with confirmation, End process tree (Shift+Delete).
- **Event Stream**: one live feed of file changes, Git state, process spawn/exit, ports opening and closing, PTY sessions, task results, debugger, security and resource-pressure events.
- **Logs**: tail -f any file (handles rotation) or Elysius IDE's own log, with level colouring, filter/regex and follow mode.
- **Security Audit**: npm/pnpm audit, pip-audit, cargo audit and govulncheck when installed; a committed-secret scanner (AWS, GitHub, Slack, Stripe, private keys, JWTs, DB URLs…, with masked previews); and config checks for env files not ignored or committed, curl-pipe-sh scripts, unpinned or git dependencies, missing lockfiles, root containers, world-writable files and stray key material. Results are graded A–F.
- **Architecture**: a force-directed import graph for JS/TS (including tsconfig path aliases), Python, Go, Rust and CSS. Directory clustering, cycle detection (Tarjan SCC), most-imported/most-dependent lists, optional external packages. Double-click a module to open it.
- **Web App**: run a website as an app in its own window, beside your code on the canvas: YouTube, Spotify, ChatGPT, Claude, GitHub, MDN, Notion, your local dev server, or any URL. Back/forward/reload, an address bar that also searches, mute, zoom, and "Add to your apps" for your own tiles. Links that open a new window open as a new web-app window, and video full screen fills the screen. Logins are remembered. See [Web apps](#web-apps).
- **Desktop App**: run any installed program, an already-open window, or any file inside a Elysius IDE window. See [Desktop apps](#desktop-apps).
- **Agent / Agent Team**: AI coding agents on your Claude, ChatGPT or Copilot subscription or an API key. See [AI agents](#ai-agents).
- **Markdown / JSON viewers**: live markdown preview (sanitised with DOMPurify, follows unsaved edits) and a collapsible JSON tree with path copy, filtering and JSON Lines support.

## Keyboard

One rule per modifier key, so the keys are guessable. **F1** shows all of them on one page, with a filter.

| Keys | What they do |
|---|---|
| **Alt + first letter** | open (or go to) a tool: **C** code editor, **T** terminal, **E** explorer, **F** find in files, **G** git, **D** debugger, **B** build, **U** unit tests, **A** agent, **M** multi-agent team, **P** preview, **W** web app, **O** other program, **I** API tester, **S** system monitor, **N** network, **L** logs, **K** database, **H** SSH hosts, **V** events, **R** running processes, **J** JSON, **Y** architecture, **X** security audit. **Alt+Shift+letter** opens a new one. Inside a terminal, Alt+letters belong to the shell |
| **Ctrl+Shift + key** | move between windows: **A/D** left/right, **W/S** up/down, **F** free look, **T** reopen the last closed window, **N** new window like this one |
| **Ctrl+Alt + key** | arrange: arrows snap, **1–9** workspaces (+Shift moves the window), **T** tile, **D** show desktop, **C** keep only the code, **L** save layout, **B** new board, **PageDown/PageUp** next/previous board, **Home** back to the start, **Shift+arrows** pan |
| **Ctrl + key** | the usual basics: **N** new file, **S** save, **F** find, **H** replace, **P** go to file, **O** open folder, **W** close window, **Tab** switch window, **1–9** window N, **,** settings |
| **F-keys** | **F1** shortcuts, **F5** run with debugger / continue, **Ctrl+F5** run, **Shift+F5** stop, **Ctrl+Shift+F5** restart, **F9** breakpoint, **F10/F11/Shift+F11** step over/into/out while debugging, **F10** or **Alt** menu bar otherwise, **Shift+F10** window menu, **F11** full screen |

Every tool shows its key in the dock tooltip and the command palette. The ones that moved: new file is **Ctrl+N** (Ctrl+F is find again), and the old Ctrl+Shift+E/G/H, Ctrl+Shift+R/L and Alt+` became Alt+E/G/F, Ctrl+Alt+C/L and Ctrl+Tab.

Themes: **Minimal** and **Minimal Dark** (a calm, ordinary look: plain UI font, no glow, grid, scanlines or capitals), plus the neon ones: ELYSIUS, FSOCIETY, E CORP, AMBER CRT, DARK ARMY, ICEBREAKER, GHOST. The first launch asks which theme you want (arrow keys preview each one live). You can also set a custom accent, glow intensity, scanlines and grid.

## Architecture

```
main/
  main.js          Electron bootstrap: app:// protocol, CSP, hardened session, IPC wiring
  preload.js       sandboxed contextBridge: window.phantom.invoke / on (channel allowlist)
  registry.js      builds the backend core and loads services
  util.js          exec/walk/which helpers (no Electron imports)
  services/*.js    one module per domain: fs, watch, pty, sys, proc, net, git, search, http,
                   db, ssh, audit, tasks, debug, arch, logs, events, store, app,
                   agent (solo sessions), orchestra (agent teams)
  agents/          providers.js (CLI drivers + Anthropic/OpenAI tool loops), tools.js (workspace
                   tools for API agents), sandbox.js (snapshots, worktrees, diffs, apply),
                   accounts.js (keychain-encrypted API keys)
renderer/
  index.html, css/ base · window manager · tool styles
  js/core/         api (bridge, shared pollers, telemetry), wm (window manager), shell (chrome,
                   palette, keys, layouts), docs (Monaco models, breakpoints), settings (themes),
                   project, ui (modals/menus/toasts), graph (canvas plots), dom
  js/apps/*.js     one module per tool: { id, title, icon, size, create(win, state) → instance }
tools/
  backend-test.js  integration tests for every service (runs in plain Node)
  agent-test.js    agents: sandboxes, tools, parsers, solo review flow and a scripted team run
  ot-test.js       randomised convergence tests for the collaboration engine
  p2p-test.js      host + guest find each other on the internet DHT with only the code (needs internet)
  tailscale-test.js  live sessions over Tailscale against a described tailnet
  collab-test.js   host + 2 guests over real encrypted TCP, concurrent editing
  devbridge.js     dev harness: serves the renderer over HTTP with the real backend (for UI testing)
```

Adding a tool means writing one file in `renderer/js/apps/` and registering it in `main.js` (and optionally the dock). A tool's `instance` can implement `serialize`, `apply`, `onResize`, `onShow`, `onFocus`, `canClose` and `destroy`. The window manager handles persistence, instances and workspaces.

**Security model.** The renderer runs with `contextIsolation`, `sandbox: true` and `nodeIntegration: false`. It is served only from the `app://` scheme, with path-traversal checks, a strict CSP (no remote scripts, no eval), navigation blocked and new windows denied. IPC handlers accept calls only from Elysius IDE's own origin and validate their inputs. Git refs and SSH hosts/users are validated against option injection. Commands use `execFile` without a shell; the exception is user-authored build tasks, which run in a shell just as they would in a terminal. Process signals refuse Elysius IDE itself and PID ≤ 1. Port probes are limited to loopback. Deletes go to the system trash. Database passwords and API auth values are never persisted.

**Performance.** Drawing uses the graphics card (turn it off under **Settings → Graphics**; it also switches itself off after repeated GPU crashes). Crashes are written to `crash.log` in the data folder. All monitors share pollers, so one backend sample serves every window. Polling pauses for hidden or minimised windows and background workspaces. Backend snapshots are cached and de-duplicated. On Linux the file watcher skips `node_modules`, `.git` and build output. Terminal output is batched, and Monaco models are shared and reference-counted.
