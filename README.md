# SchoolOS

**A calm, black-and-white desktop for your MySchool account, made for students of the European School Luxembourg II.**

SchoolOS signs in to MySchool (sms.eursc.eu) with your normal school account. It keeps your homework, tests, grades and every past term report in one fullscreen app that starts with Windows. It also has AI study guides, your desktop apps and a big clock.

![SchoolOS overview](docs/screenshots/overview.png)

<sub>Screenshots use a made-up demo student. No real grades or names.</sub>

## Download

**[⬇ Download SchoolOS-Setup.exe](../../releases/latest)** (Windows 10/11, about 40 MB)

1. Run `SchoolOS-Setup.exe`. Windows may show *"Windows protected your PC"*. Click **More info → Run anyway** ([why?](#why-does-windows-warn-me)).
2. Pick your options (start with Windows, desktop shortcut, morning sync) and click **Install**. No administrator rights are needed.
3. SchoolOS opens and walks you through setup:
   - **Your name**: what SchoolOS greets you with.
   - **Your school account**: the school's sign-in page (`sts.eursc.eu`) opens. Sign in like you do for MySchool and tick *Keep me signed in*.
   - **Your look**: a theme and an accent colour.
   - **AI (optional)**: uses the Claude app on your PC, or an Anthropic API key.

### Without a computer: SchoolOS on a server

You can also run SchoolOS on a small always-on server. It syncs by itself during the day, sends notifications to your phone, and opens on any phone or computer like an app. **[How to set it up](docs/CLOUD.md)** (Fly.io or any Docker host, a few dollars a month).

## What it does

| | |
|---|---|
| **Overview** | Widgets you can arrange: today's timetable (with room changes and cancelled lessons), next lesson, next test, study plan, study streak, goals, weather, to-do, focus timer, music controls. Plus what's due, recent grades, your desktop apps and a big clock |
| **Assignments** | Every task and test with your teacher's own instructions from MySchool |
| **Grades** | All marks per subject, a target average (goal) per subject, a "what do I need on the next test?" calculator and a European Bac estimate |
| **Records** | Every term report since P1, parsed into one table, an AI summary of what your teachers wrote about you over the years, and a shareable year-in-review card |
| **Calendar** | Your deadlines by month, a week view with your timetable, and an automatic revision plan before every test |
| **AI** | Learning PDFs and task help written for a specific test, based on your course syllabus and recent lessons, with a live preview while it writes. Flashcards with spaced repetition, and practice tests that Claude marks |
| **Settings** | Themes (Midnight, Liquid Glass, Milky, Opaque, Outline, Aurora), accent colour, fonts, text size and weight, layout, density, app panels, clock, wallpapers, lock screen, notifications, automatic updates, start with Windows, backup and restore, and your school |

Also: SchoolOS runs in **its own window** (not a browser) and sits in the **tray** when you close it · a small always-on-top **mini widget** · **Windows notifications** for new grades, new homework, room changes and what's due tomorrow, with buttons to open or tick off the task · **Focus mode** (Pomodoro timer) · a **lock screen** after you've been away · **automatic updates** from GitHub · works for **every European School** that uses MySchool.

Keyboard: **Ctrl+Space** (or Ctrl+K) finds anything, **1–7** switches tabs, **F11** leaves or enters fullscreen, **Esc** closes a panel.

## Screenshots

| | |
|---|---|
| ![Assignments](docs/screenshots/assignments.png) | ![Records](docs/screenshots/records.png) |
| **Assignments** with your teacher's instructions | **Records**: every term report and an AI summary |
| ![Liquid Glass theme](docs/screenshots/theme-liquid-glass.png) | ![Customization](docs/screenshots/customization.png) |
| The **Liquid Glass** theme | **Customization**: themes, fonts, layout and clock |
| ![Calendar](docs/screenshots/calendar.png) | ![First-run setup](docs/screenshots/setup.png) |
| **Calendar** | **First-run setup** |

## Privacy

- **Your password is never seen or stored.** You sign in on the school's own page. SchoolOS keeps only the signed-in MySchool session, in a private Edge profile on your PC.
- **Everything stays on your computer.** There is no SchoolOS server and no account. Your grades and reports are saved only in the install folder (`%LOCALAPPDATA%\Programs\SchoolOS`).
- **AI is optional.** When you ask for a study guide, the assignment details are sent to Claude (Anthropic), either through your own Claude app or your own API key. Nothing is sent otherwise.
- Opening an assignment's details marks it as read in MySchool. SchoolOS marks it as unread again straight after.

## Why does Windows warn me?

Windows SmartScreen shows *"Windows protected your PC · Unknown publisher"* for any new program that isn't signed with a paid code-signing certificate and hasn't been downloaded by many people yet. It doesn't mean a virus was found. SchoolOS is open source: you can read every line here or [build the installer yourself](#build-from-source). The warning goes away as more people download it, or once the installer is code-signed.

## Uninstall

Windows **Settings → Apps → Installed apps → SchoolOS → Uninstall**. This removes the app, its data and the saved sign-in. Study guides in `Documents\SchoolOS Study Guides` are kept.

## Build from source

You need Windows 10/11 and [Node.js](https://nodejs.org) 20+. The C# compiler already comes with Windows. The build downloads the Microsoft WebView2 SDK (for the app window) from NuGet once and checks its hash.

```powershell
git clone https://github.com/hdsbvis/SchoolOS.git
cd SchoolOS
powershell -ExecutionPolicy Bypass -File build.ps1
```

This creates `dist\SchoolOS-Setup.exe`. Without building, you can also run the server directly with `npm install` and then `node server.cjs`, and open http://127.0.0.1:4723.

### How it works

| File | Role |
|---|---|
| `server.cjs` | Local web server on `127.0.0.1:4723` (local only): API, sync scheduling, AI jobs |
| `sync.cjs` | Talks to MySchool: courses, assignments, grades, course diary, exercise details, timetable (iCal), term reports |
| `extras.cjs` | Windows notifications, auto-update, flashcards, practice tests, wallpaper, media keys |
| `edge-auth.cjs` | Opens the school sign-in page in Edge (DevTools protocol) and keeps the session cookies |
| `absences.cjs` | Reads the school's "Teachers' daily absences" board (a view-only Excel sheet on SharePoint) from its embedded view |
| `reports.cjs`, `pdftext.cjs` | Reads the term-report PDFs (interim, semester and primary layouts) |
| `app/index.html`, `app/extras.js` | The interface (no framework) |
| `launcher/SchoolOS.cs` | `SchoolOS.exe`: starts the server and shows the app in its own window (WebView2), with the tray icon and the mini widget |
| `app/mini.html` | The mini widget |
| `launcher/appscan.cs` | Lists your desktop shortcuts and their icons for the app panels |
| `installer/Setup.cs` | The installer and uninstaller |

Pull requests are welcome, especially for other European Schools. They all use the same MySchool, but their report layouts may differ.

## Disclaimer

SchoolOS is an unofficial student project. It is not made, endorsed or supported by the European Schools or by MySchool. It only reads what your own account can already see. Use it at your own risk.

## License

[MIT](LICENSE)
