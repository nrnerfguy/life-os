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

Backup files leave out your Notion token and Google connection details. Type the Notion secret
again on the website. Google Calendar sign-in works on the Mac app only. Recipe photos and the
Daily Photo folder stay on the Mac.

## Get website data on the Mac app

Your Mac app can copy the website data by itself. This goes one way: website → Mac.

1. In Railway, open the `life-os` service → **Variables** and add:
   - `LIFEOS_SYNC_KEY` = a long random string (16 or more characters).

   Click **Deploy**.
2. On the Mac app, open **Settings → Website data**. Type your website link (for example
   `https://your-site.up.railway.app`). Paste the same value as the sync key. Click **Save**.
3. Click **Get data now**. Life OS copies the website data to the Mac and saves a safety copy of
   the old Mac data first.

With **Get website data when Life OS opens or comes to the front** on, the Mac app does this
by itself when it opens or comes to the front. The website link and key stay on the Mac and are
left out of backup files.

- The sync replaces the tracker data on the Mac: habit list, ticks, plans, ratings and notes,
  to-dos, weekly reviews, recipes and recipe photos. Mac settings stay: Daily Photo folder,
  backup folder, Notion, Google and the sync setup.
- If this Mac has its own data that is not on the website (before the first copy, or after
  changes on the Mac), the automatic copy waits. Open **Settings → Website data** and click
  **Get data now** to replace the Mac data with the website data.
- Data you add on the Mac does not go to the website. To move it there, use **Download backup**
  on the Mac and **Restore backup** on the website.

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
