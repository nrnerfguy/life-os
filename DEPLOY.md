# Put Life OS online (free)

Use Railway's Free plan. It costs $0 a month and needs no credit card. Your site gets a
`https://…up.railway.app` link and asks for a password before it shows any data. You can also
add a 6-digit code that only Life OS on your Mac shows.

The Mac app does not change. It stays open with no password. The password starts only when the
website has `LIFEOS_PASSWORD` set.

## Steps

1. Go to [railway.com](https://railway.com) and sign in with GitHub.
2. Choose **New Project → Deploy from GitHub repo** and pick `life-os`. Railway uses the
   `Dockerfile` in this repo to install, build and start the app.
3. Add a volume: right-click the project canvas (or press ⌘K), choose **Volume**, connect it to
   the service, and set the mount path to `/data`. This keeps your database and photos.
4. Open the service → **Variables** and add:
   - `LIFEOS_PASSWORD` = the password you want.

   To add the 6-digit code step, open Life OS on your Mac → **Settings → Phone sign-in code**,
   click **Set up in Railway**, and copy the secret. In Railway add one more variable:
   - `LIFEOS_CODE_SECRET` = that secret.

   The Dockerfile already sets `HOST=0.0.0.0`, `DATA_DIR=/data`, `LIFE_PHOTO_DIR=/data/photos`
   and `TRUST_PROXY=1`. Railway sets `PORT` itself.
5. Open the service → **Settings → Networking → Generate Domain**. Copy the
   `https://…up.railway.app` link.
6. Open **Plans** and choose **Downgrade to Free** ($0, no card). A new account starts on a
   30-day trial with a one-time $5 credit. If Railway does not show Free yet, choose it as soon
   as the trial ends.
7. Open the link on your iPhone. Sign in, then tap **Share → Add to Home Screen**.

## Move your data

1. On the Mac app: **Settings → Download backup**.
2. On the website: **Settings → Restore backup** and pick that file.

Backup files leave out your Notion token and Google connection details. After a restore, type the
Notion secret again on the website, or turn on sync (below) to copy it from the Mac. Google
Calendar sign-in works on the Mac app only. Backup files do not hold recipe photos or the Daily
Photo folder; sync copies recipe photos both ways.

## Sync the website and the Mac app

Life OS keeps your Mac and website data together. New data on one side is added to the other
side. Nothing is replaced.

1. In Railway, open the `life-os` service → **Variables** and add:
   - `LIFEOS_SYNC_KEY` = a long random string (16 or more characters).

   Click **Deploy**.
2. On the Mac app, open **Settings → Website sync**. Type your website link (for example
   `https://your-site.up.railway.app`). Paste the same value as the sync key. Click **Save**.
3. Click **Sync now**.

With **Sync with my website when Life OS opens or comes to the front** on, the Mac app syncs
by itself. The website link and key stay on the Mac and are left out of backup files.

- The Mac adds new data from the website: habits and ticks, plans, ratings and notes, to-dos,
  weekly reviews, recipes and recipe photos. The website gets new data from the Mac too: the
  same lists and recipe photos. A recipe photo goes to the website on the first sync after you
  save the recipe on the Mac.
- Your Notion connection copies between the Mac and the website, so you can log workouts and
  reps on your phone. The Mac app reads the same Notion page, so phone workouts show up on the
  Mac. The sync key protects the connection in transit, and backup files still leave it out.
- Sync only adds items and ticks. It does not erase, uncheck, rename or edit items on the other
  side. To undo or remove an item everywhere, change or delete it on both sides.
- The Mac keeps its own settings: Daily Photo folder, backup folder and Google Calendar. The
  website keeps its own settings.
- **Sync now** saves a safety copy of the Mac data in the backups folder first.
- If a recipe photo cannot be copied, the recipe still syncs. Life OS tries the photo again on
  the next sync.

## Helper on the phone

The Settings page on the phone has a small **Helper** button. Type a fix or a new idea, then
tap **Send to Helper**. Life OS saves the note and posts it as an issue in your `life-os` repo
on GitHub. In your next chat, tell the Helper to check Helper notes. The posted issue number
shows in the Helper sheet. When the issue closes, the note shows **Done**.

- **One-tap send:** make a GitHub fine-grained token for `nrnerfguy/life-os` with **Issues** read
  and write. On your phone, open **Settings → Helper → Set up one-tap send** and paste the token.
  You can also set `LIFEOS_HELPER_TOKEN` in Railway → Variables.
- **Without a token:** Life OS saves the note and shows a **Post on GitHub** button that opens a
  ready issue in your browser. Post it there, then tell the Helper in chat to check Helper notes.
- Notes are public in the repo. Do not add private data.
- The token stays on the server and is left out of backup files.

## Good to know

- The Free plan includes $5 of usage each month, 1 project, and one 0.5 GB volume. If the usage
  runs out, the site stops until the next month. Your data stays.
- Free services sleep after 5 to 10 minutes with no use and wake on the next visit. The first
  visit can take a few seconds; reload if it does not open.
- One sign-in lasts 1 year per browser. With `LIFEOS_CODE_SECRET`, sign-in needs your password
  and the 6-digit code from Life OS on your Mac. The code changes every 30 seconds. The website
  never shows the code. If your Mac is off, a new sign-in waits until it is on.
- To change the password, edit `LIFEOS_PASSWORD` in Railway. Old browser sessions sign out.
- To turn off the code step, delete `LIFEOS_CODE_SECRET` in Railway. The site then asks for the
  password only.
- The Mac app uses the same code with no password. Do not set `LIFEOS_PASSWORD` on the Mac.
