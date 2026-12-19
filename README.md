# Mood Indigo admin panel

Edits everything on the website that changes during the fest: **sponsors, merch, events, festival days, venues, and the contact teams and people**. Each event is entered once and appears on both the Events page and the Live Now timeline. One Node server holds it all:

- **Admin UI** at `/` (React). Sign in, add and edit items, upload images, drag items into order, hide items without deleting them, and manage other admins.
- **Public API** at `/api/public/...`, read by the website (`../mainwebsite2026`).
- **Uploads** at `/uploads/...`: images stored on the server's disk.
- **Database:** SQLite, a single file at `data/content.db`.

## Run it locally

Needs Node 22.9 or newer.

```bash
npm install
cp .env.example .env          # set ADMIN_EMAIL and ADMIN_PASSWORD (10+ characters); NODE_ENV=development locally
npm run seed                  # optional: adds the 4 festival days, 5 venues and 11 contact teams the site already uses
npm run dev                   # API on :4000, admin UI on http://localhost:5180
```

Point the website at it: in `../mainwebsite2026/.env.local` put `VITE_API_URL=http://localhost:4000`, then restart `npm run dev` there.

## How content works

`server/schema.js` is the single source of truth. Each content type lists its fields (text, image, date, time, select, list, or a reference to another type). The admin UI builds its forms from that file, and the API validates every save against it. **To add a new kind of content, add an entry there.** No database migration is needed.

- **Events = Live Now:** an event has its category, day, start and end time, and venue. Saving it puts it on the Events page in its category and on Live Now at its day and time. Competitions appear on Live Now only.
- **Not announced yet:** day, times and venue can be left empty. The event then shows on the Events page without them, and joins Live Now and the app once they are filled in. A festival day runs until 6 AM: 12:30 AM on Dec 21 is the night of the 21st.
- **The app:** events are kept the same here and in the Mood Indigo app, whichever admin they are edited in. A change here reaches the app in a few seconds, one in the app's admin reaches the website within a minute (`APP_SYNC_SECONDS`, 30 by default). If the same detail is changed in both, the later edit wins. Deleting in the app hides the event here; hiding or deleting here deletes it in the app, unless people have booked it. *App events* shows what is different or stuck. Set `APP_API_URL`, `APP_EVENTS_USERNAME`, `APP_EVENTS_PASSWORD` (the app admin's events-only login) and `APP_SYNC=auto` in `.env`. A venue needs its latitude and longitude for the app's map.
- **Dropdowns, not typing:** category, day, venue, status, sponsor tier and team are always picked from lists, and times use hour / minute / AM-PM pickers stored as real 24-hour times. Venue, day and team names must be unique, so a list never holds two spellings of the same thing.
- **Excel:** every list has *Import from Excel* and *Export to Excel*. The template's Category / Day / Venue / Status / Time cells are dropdowns filled from the panel. An import checks every row first and saves nothing until all rows are right. Re-importing a row with the same name + day + start time updates that event instead of duplicating it.
- **Order:** what you see in the admin list is the order on the site. Drag the ⠿ handle or use the arrows. Grouped types (sponsors by tier, events by category, people by team) are ordered within each group. The schedule sorts itself by start time.
- **Hidden:** hidden items stay in the admin panel but are not sent to the website. Use this for drafts, or for a sponsor whose deal isn't final.
- **Sponsors:** one Title sponsor and up to 7 Co-Title sponsors are shown. Any extras move into Partners.
- **References:** a venue or day that an event still uses (or a team that still has people) can't be deleted until those entries are moved or deleted.
- The website caches content for 30 to 60 seconds, so an edit reaches visitors within about a minute.

## Deploy on a DigitalOcean droplet behind Cloudflare

1. **Server.** On the droplet (Ubuntu), install Node 22 and copy this folder (without `node_modules`). Then:
   ```bash
   npm ci && npm run build
   cp .env.example .env && nano .env      # NODE_ENV=production, PUBLIC_URL=https://admin.<your-domain>, ADMIN_EMAIL/ADMIN_PASSWORD
   npm run seed                            # first time only
   ```
2. **Keep it running** with pm2: `npm i -g pm2 && pm2 start npm --name mi-admin -- start && pm2 save && pm2 startup`.
3. **nginx** forwards the subdomain to the app, which listens on 127.0.0.1:4000 only:
   ```nginx
   server {
     listen 443 ssl; server_name admin.<your-domain>;
     ssl_certificate /etc/ssl/cloudflare-origin.pem; ssl_certificate_key /etc/ssl/cloudflare-origin.key;
     client_max_body_size 6m;
     location / { proxy_pass http://127.0.0.1:4000; proxy_set_header Host $host;
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for; proxy_set_header X-Forwarded-Proto $scheme; }
   }
   ```
4. **Cloudflare.** Add an `A` record `admin` → droplet IP, proxied (orange cloud). Set SSL/TLS to **Full (strict)** with a Cloudflare Origin Certificate (the paths above). Optionally add a Cache Rule to cache `admin.<your-domain>/api/public/*`, which respects the API's 60-second `s-maxage`. Cloudflare Access can also put an extra login in front of the admin UI; leave `/api/public/*` and `/uploads/*` open.
5. **Website.** Build `../mainwebsite2026` with `VITE_API_URL=https://admin.<your-domain>`. You can also set `CORS_ORIGINS=https://<your-domain>,https://www.<your-domain>` in `.env` here to limit which sites can read the API from a browser.
6. **Back up** the two things that hold content: `data/content.db` (use `sqlite3 data/content.db ".backup backup.db"`, which is safe while running) and the `uploads/` folder. DigitalOcean droplet backups or a nightly cron + `rsync` both work.

After the first sign-in, remove `ADMIN_PASSWORD` from `.env` and add other admins from the **Admins** page.

## Data migrations

On start the server applies any pending one-time changes to the data (`server/migrate.js`), writing a backup copy first (`data/backup-before-v<N>-<time>.db`). Version 2 merged the old Schedule list into Events and matched typed venues and times to the lists.

## Useful commands

| Command | What it does |
|---|---|
| `npm run create-admin -- you@x.com "long password" "Name"` | Adds an admin, or resets a forgotten password (signs that account out everywhere) |
| `npm run seed` | Fills empty days, venues and teams with the site's defaults |
| `npm run build` | Builds the admin UI into `client/dist` (served by `npm start`) |

## Security notes

- Passwords are hashed with scrypt. Sessions are random tokens in an httpOnly, SameSite=Strict cookie, and only their hash is stored. Sign-in is limited to 10 failed tries per IP and per email every 15 minutes.
- Every write needs the session and an `X-Admin` header, which blocks cross-site request forgery.
- Uploads must be real PNG, JPG, WebP, GIF, AVIF or SVG files (5 MB by default). They get random names, and SVGs are served sandboxed so they can't run scripts.
- Uploaded files aren't deleted when an item is removed or its image replaced. Clean out `uploads/` by hand if disk space ever matters.
