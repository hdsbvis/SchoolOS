# SchoolOS on a server (no computer needed)

The Windows app only syncs while your computer is on. A SchoolOS server runs on a small always-on machine
in a data centre, so it can:

- sync with MySchool by itself every 3 hours between 06:00 and 22:00,
- send new grades, new homework, room changes and "due tomorrow" to your phone as notifications,
- open on any phone, tablet or computer, like an app (add it to your Home Screen).

It is the same SchoolOS, protected by a password that only you know.

## What it costs

Any machine that runs Docker works. The steps below use [Fly.io](https://fly.io) (it needs a payment card).
One small machine (shared CPU, 512 MB) plus a 1 GB disk costs a few dollars a month. Check Fly's current
prices before you start.

## What is stored on the server

- Your MySchool data (homework, grades, timetable, reports), your settings and study material.
- The signed-in MySchool and Microsoft session, in a browser profile on the server's disk. That's how it syncs
  without you. **Your school password is never stored**: you type it into the school's own sign-in page.
- Your Anthropic API key, if you add one, encrypted with your SchoolOS password.

Anyone who knows your SchoolOS password can see all of this, so pick a long one that you don't use anywhere else.
If your school has rules about where your school account may be used, check them first.

## Set it up on Fly.io (about 15 minutes)

You need the SchoolOS files (`git clone https://github.com/hdsbvis/SchoolOS`, or download the ZIP from
GitHub) and a terminal opened in that folder.

1. Install the Fly tool (Windows PowerShell):
   ```powershell
   iwr https://fly.io/install.ps1 -useb | iex
   ```
2. Make an account, or sign in:
   ```powershell
   fly auth signup
   ```
3. Create your app. Pick your own name instead of `schoolos-yourname`; it becomes your address
   (`https://schoolos-yourname.fly.dev`):
   ```powershell
   fly launch --no-deploy --copy-config --name schoolos-yourname
   ```
   If it asks whether to change the settings, answer no.
4. Create the disk where SchoolOS keeps your data:
   ```powershell
   fly volumes create schoolos_data --size 1 --region cdg
   ```
5. Set your SchoolOS password (8 characters or more; a long sentence is best):
   ```powershell
   fly secrets set SCHOOLOS_PASSWORD="choose a long password here"
   ```
6. Start it:
   ```powershell
   fly deploy
   ```
7. Open `https://schoolos-yourname.fly.dev`, enter your password, and go through the setup.
   At **Connect your school account**, the school's sign-in page appears inside SchoolOS. It is a browser
   running on your server. Tap the fields, type like normal and tick **Keep me signed in**. When MySchool
   opens, the screen closes and the first sync starts.

## On your phone

**iPhone (iOS 16.4 or newer):** open your SchoolOS address in Safari › Share › **Add to Home Screen**. Open
SchoolOS from the Home Screen, sign in, then go to Settings › Notifications › **Turn on**. iPhones only
allow notifications for web apps opened from the Home Screen.

**Android:** open the address in Chrome › menu › **Install app** (or Add to Home screen), then Settings ›
Notifications › **Turn on**.

You can turn notifications on for several devices, for example your phone and your laptop.

## Teachers' absence board

Settings › Your school › Teachers' absence board › **Connect**. Microsoft's sign-in page appears inside SchoolOS:
sign in with your school email and password (the same as MySchool; Microsoft 365 checks them separately, so this
is a second sign-in) and answer **Yes** to "Stay signed in?".
When the table loads, the screen closes. The server then checks the board every hour on school days, shows it
in the **Teacher absences** widget, marks your lessons in the timetable and sends a notification when one of
your lessons has its teacher away. SchoolOS only reads the table as the page shows it; it never downloads the
school's file. The board is the one for Luxembourg II; for another school, set `SCHOOLOS_ABSENCES_URL` to the
"embed" link of its sheet.

## Bring your settings from the Windows app

In the Windows app: Settings › Desktop, notifications & updates › Backup › **Save**. On the server:
the same place › **Restore**, and pick that file. Your look, widgets, to-dos, flashcards and practice tests
come across. Homework and grades come back with the first sync.

## Keeping it running

- **Updating:** get the newest files (`git pull`), then run `fly deploy` again. Your data stays on the disk.
- **"Sign-in expired":** Microsoft asks everyone to sign in again now and then. SchoolOS shows it in
  Settings; press **Reconnect MySchool** and sign in again.
- **Change the password:** `fly secrets set SCHOOLOS_PASSWORD="new password"`. Everyone is signed out, and you
  need to enter your Anthropic API key again if you had one.
- **Logs:** `fly logs`.
- **Delete everything:** `fly apps destroy schoolos-yourname` removes the server and its disk.

## Other hosts

The `Dockerfile` works on any server with Docker:

```sh
docker build -t schoolos .
docker run -d --restart unless-stopped -p 8080:8080 -v schoolos-data:/data \
  -e SCHOOLOS_PASSWORD="choose a long password here" -e TZ=Europe/Luxembourg schoolos
```

Put it behind HTTPS (for example Caddy or a Cloudflare Tunnel). Phones only allow notifications and
Home Screen apps over HTTPS.

Settings (environment variables):

| Variable | Default | What it does |
|---|---|---|
| `SCHOOLOS_PASSWORD` | (required) | The password for opening SchoolOS |
| `TZ` | `Europe/Luxembourg` | Time zone for sync hours and reminders |
| `SCHOOLOS_SYNC_HOURS` | `3` | Hours between syncs (06:00 to 22:00) |
| `PORT` | `8080` | Port it listens on |
| `SCHOOLOS_DATA` | `/data` | Where your data is kept |

## What's different from the Windows app

The server has no desktop, so there is no app launcher for your computer's programs, no media keys, no
mini widget and no "start with Windows". Study guides need an Anthropic API key (Settings › AI engine),
because the Claude app on your computer isn't on the server.
