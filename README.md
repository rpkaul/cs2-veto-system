# CS2 Map Veto

Real-time Counter-Strike 2 map veto system with Bo1/Bo3/Bo5, FACEIT and Wingman formats, custom sequences, coin flip, side selection, turn timers, and Discord webhook support.

Runs entirely on **Cloudflare Workers** (free plan): a Worker serves the React app, and a Durable Object handles live veto rooms over WebSockets and stores everything in its built-in SQLite database.

## One-click deploy

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/rpkaul/cs2-veto-system)

1. Click the button and sign in to Cloudflare (a free account works).
2. Enter an **ADMIN_PASSWORD** (at least 8 characters) when asked, then click **Create and deploy**. Cloudflare copies this repo to your GitHub, builds the app, and creates the Durable Object for you.
3. Open your new `*.workers.dev` URL.

Future pushes to your copy of the repo are deployed automatically.

## Admin Login

- URL: `https://<your-app>.workers.dev/admin`
- Username: `admin`
- Password: the `ADMIN_PASSWORD` you entered during deploy.

There is no built-in default password. If you left `ADMIN_PASSWORD` empty (or under 8 characters), a random 16-character password is generated the first time the app starts and printed **once** in the Worker logs (Cloudflare dashboard → your Worker → **Logs**, look for `[SETUP]`). You'll be asked to change it on first login.

`ADMIN_PASSWORD` is only used to create the first admin account. Changing it later does nothing; change the password from the admin panel instead. All passwords must be at least 8 characters.

## Optional settings

| Setting | Where | What it does |
| --- | --- | --- |
| `ADMIN_PASSWORD` | Asked for during deploy (Worker secret) | Password for the first `admin` account. |
| `JWT_SECRET` | Worker → Settings → Variables and Secrets (type: Secret) | Secret used to sign admin logins. If unset, a random one is generated and stored automatically. |
| Custom domain | Worker → Settings → Domains & Routes | Serve the app on your own domain. |
| Discord webhook | Admin panel | Posts the veto summary to Discord when a match finishes. |

## Local development

Requires Node.js 18+.

```bash
npm install          # installs Wrangler
npm run build        # builds the React client into client/build
npm run dev          # runs the Worker + Durable Object locally at http://localhost:8787
```

To pick the local admin password, copy `.dev.vars.example` to `.dev.vars` and set `ADMIN_PASSWORD` before the first run. Otherwise the generated password is printed in the terminal.

For live-reloading the UI while editing, keep `npm run dev` running and in a second terminal run `npm run dev:client` (React dev server on http://localhost:3000, talks to the Worker on :8787).

> **Windows:** if `npm run dev` fails with `SQLITE_CANTOPEN`, the project folder path is too long for Windows. Move the project to a shorter path or run `npx wrangler dev --persist-to C:/tmp/veto-state`.

### Auto-deploy with GitHub Actions

[`.github/workflows/deploy.yml`](.github/workflows/deploy.yml) builds and deploys on every push to `main` (and can be run by hand from the **Actions** tab). In the repo's **Settings → Secrets and variables → Actions**, add:

- Variable `CLOUDFLARE_ACCOUNT_ID`: your Cloudflare account ID.
- Secret `CLOUDFLARE_API_TOKEN`: create one at Cloudflare dashboard → My Profile → API Tokens → **Create Token** → "Edit Cloudflare Workers" template.

Without `CLOUDFLARE_ACCOUNT_ID` the workflow is skipped. Copies made with the Deploy button use Cloudflare's own Workers Builds instead. Worker secrets such as `ADMIN_PASSWORD` are kept between deploys.

### Manual deploy from your machine

```bash
npx wrangler login
npm run build
npm run deploy
```

## Project layout

```
client/          React app (served as static assets)
  src/realtime.js  WebSocket client (auto-reconnect, keep-alive)
worker/
  index.js       Worker entry: routes /api/* and /ws to the Durable Object, everything else to the app
  hub.js         VetoHub Durable Object: rooms, veto logic, REST API, users, timers (alarms)
  crypto.js      JWT (HS256) and PBKDF2 password hashing via Web Crypto
  discord.js     Discord webhook notifications
wrangler.jsonc   Cloudflare configuration
```

## Tech Stack

React 19 · Cloudflare Workers · Durable Objects (SQLite, WebSocket Hibernation, Alarms)
