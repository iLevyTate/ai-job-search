# Job search desk

A localhost desk that talks to Claude Code in this repo. Native Chat, a Claude-only Terminal tab, and Files share one folder and one conversation. Works on **macOS, Windows, and Linux**.

## Install the app

Download **Job Search Desk** from [Releases](https://github.com/iLevyTate/ai-job-search/releases):

| OS | Installer |
| --- | --- |
| Windows | `JobSearchDesk-*-win-x64.exe` (NSIS: replace or keep the old app) or the portable `.exe` |
| macOS Apple Silicon | `JobSearchDesk-*-mac-arm64.dmg` |
| Linux | `JobSearchDesk-*-linux-x86_64.AppImage` |

Then:

1. Run the installer. On Windows it asks whether to replace the previous Job Search Desk or keep a copy, then adds Start Menu and Desktop shortcuts and launches the app. If Windows SmartScreen says it protected your PC, click **More info**, then **Run anyway**. That warning is a missing signature, not a virus scan. macOS: open the `.dmg` and drag the app to Applications. Linux: mark the AppImage executable and run it.
2. Click **Start a new job search** to create a Job Search Desk folder in Documents. You can also open an existing job-search folder or choose a different location.
3. The desk starts Claude Code as soon as it opens. If Claude Code is missing, it runs Anthropic's official installer. If you are signed out, click **Sign in to Claude Code**: a terminal window opens running Claude Code's own sign-in (`claude auth login`). Finish it there with your Claude plan or an Anthropic Console API key. Desk never handles the link, the code, or the token; it only asks Claude Code whether you are signed in and carries on when the answer is yes.
4. If Claude in Chrome is missing, first run and the sign-in card show **Add Claude in Chrome**. That opens the official Chrome Web Store page. Add the extension; Desk turns it on once Chrome has it. Chrome does not let Desk pack the extension into the installer.

A second click of the shortcut focuses the window that is already running. It does not start a second desk.

macOS Gatekeeper: the release is unsigned. In Finder, right-click the app → **Open**.

After signing in, click **Find jobs**. Choose a résumé, enter a job title or type of work, and enter a city, region, or remote preference. Click **Search for jobs**, then **View job results** when matches are ready. Desk fills in your last role and location when you return to the same workspace. Use **Larger text** on the welcome screen, sign-in screen, or in the app header if you prefer a bigger display. You can run **Setup** later to build a reusable profile for other commands.

## Start from a clone

From the repo root:

```bash
node gui/server.mjs
```

The desk prints a link that carries this launch's key (`http://127.0.0.1:8765/?token=…`) and opens it. Open that link, not the bare address: every request without the key answers 401, which is what keeps other programs on the computer out of the desk. The key changes on every start and is never written anywhere.

Same folder, terminal instead of the page:

```bash
node gui/server.mjs --cli
```

Or `bun gui/server.mjs`. Wrappers: `./gui/start.sh` (macOS / Linux) or `.\gui\start.ps1` (Windows). Add `--cli` to those too. From `gui/`: `npm start` or `npm run cli`.

Screen share or record without your hunt files:

```bash
cd gui
npm run dev:demo
```

That starts Desk on a fictional folder (Alex Rivera, Harbor Health, Northstar). The header says **Demo workspace**. Your saved job-search folder is not opened and the shared workspace pointer is not changed. `npm run record` records the same demo page.

Desk and Claude Code share one workspace pointer (`%APPDATA%\ai-job-search\workspace.json` on Windows, `~/Library/Application Support/ai-job-search/workspace.json` on macOS, `~/.config/ai-job-search/workspace.json` on Linux). Scrapes, CVs, applications, and tracker files stay in that repo. Launch either entry point and they keep using the same folder.

If `claude` lives somewhere unusual:

```bash
CLAUDE_BIN=/path/to/claude node gui/server.mjs
```

The desk listens on `http://127.0.0.1:8765/` (or the next free port up to 8774; `JOB_SEARCH_GUI_PORT` overrides). The installable app uses the same page inside its own window. The browser desk runs the same Claude runtime as the app once `npm ci` has run in `gui/`; without it, the desk falls back to a plain print-mode chat. Native Chat is the default surface. Terminal resumes the same Claude session after a transactional handoff. Files previews generated PDFs and text. Ctrl+K opens the command palette. In browser mode the conversation is kept in `.claude/desk/transcript.json` (ignored by git) so a restart brings it back.

Claude in Chrome is on when the official extension is already installed. If it is missing, Claude is launched with `--no-chrome` so a turn cannot stall waiting for it. Set `JOB_SEARCH_CLAUDE_CHROME=0` to force it off, or `=1` to force it on.

## What is on the page

- **Chat** is the conversation with Claude. Steps in the left column send the matching command; **More steps…** (Ctrl+K) lists every command.
- **Jobs** lists what Find Jobs found, best fit first, with Apply and Autofill on each row. Mark a job Interested or Ignore it; applied ones move to their own filter.
- **Applications** reads the tracker: status, deadline, the CV and cover letter (preview inline or open in their usual app), and buttons to record what happened or prepare for an interview.
- **Files** previews what Claude wrote in the current conversation.
- **Add your CV or documents** copies files into the documents folder. The **Find jobs** form accepts PDF, Word (.docx), and text résumés. Desk saves a text copy of Word résumés for Claude to read.
- **Tools check** shows which programs the steps need on this computer (TeX for PDFs, Bun for searches, Python, the Autofill browser, Claude in Chrome) and how to install each.
- The header says whether Claude **works on its own** or **asks before acting**; in the installed app, **Change** switches between the two.
- The empty chat starts with **Find jobs**. Workspaces with prior results also show a checklist for the profile, résumé, search, and first application.
- When a long step finishes while the window is in the background, the tab title gets a dot and, if you allowed it, a desktop notification.

## 32-second tour

Watch [../assets/desk-tour.mp4](../assets/desk-tour.mp4). It is a screen recording of the live Desk: Setup, Jobs, Apply, and Autofill.

## How to use it

1. Sign in only if the desk reports you are signed out. **Sign in to Claude Code** opens a terminal window with Claude Code's own sign-in; finish it there. If no window opens, run `claude auth login` in any terminal and Desk picks it up. Install Claude Code only if it is missing.
2. Click a step in the left column. **Find jobs** opens the résumé and search form. **Setup** builds a reusable profile. **Rank**, **Interview**, and **Outcome** run as soon as you click them. **Apply** accepts a job link or the posting text. **Autofill** asks for the application form link. An empty Jobs tab offers a marked-fake practice posting. **More steps…** (or Ctrl+K) lists other commands. The installed app shows **Restart** when a new Desk build is ready (the portable exe links to Releases instead).
3. While Claude works the chat says what it is doing: *Thinking*, *Reading job_search_tracker.csv*, *Writing*. Stop cancels the turn. Scroll up whenever you like; a **Latest** button brings you back. When Claude has a question, a **Needs you** card lists the choices; pick one or type your own answer. When the header says **Asks before acting** (Safe mode), the same kind of card asks before a tool runs.
4. **Scrape**, then talk: "which of these are real Staff AI roles?" **Rank** when the table is too long.
5. **Autofill** fills the employer form and hands the browser to you. Review it, then click Submit yourself. Desk shows Continue and Cancel only.
6. Keep typing the way you would in Claude Code: `/rank healthcare --top 10` works in the composer, and so does a plain question. Enter sends. Shift+Enter is a new line. New chat asks before clearing the conversation.

The header shows the permission mode in plain words: **Asks before acting** (Safe) asks before tools run and fails closed; **Works on its own** (Autonomous) may bypass permissions for the selected trusted folder. Safe is a Desk permission mode; it is not Claude CLI `--safe-mode`.

**Open in Terminal** still launches Claude Code in the same folder if you want the external terminal. Close the app or Ctrl+C to stop.

## Build a release locally

```bash
cd gui
npm ci
npm run build:renderer
npm test
npm run rebuild:native
npm run dist:dir
npm run test:packaged
```

Release CI builds Windows x64, macOS arm64 (Apple Silicon), and Linux x64. It does not build Intel Mac. Each job rebuilds native modules, validates the unpacked app, then builds the installer. See `.github/workflows/desk-release.yml`.
