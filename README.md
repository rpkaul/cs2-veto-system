# CS2 Map Veto

Map veto for Counter-Strike 2 matches. Create a match, send each team its link, and both teams ban, pick and choose sides in real time while spectators watch.

It runs on Cloudflare Workers. A free Cloudflare account is enough, and there is no server or database to manage.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/rpkaul/cs2-veto-system)

![A Bo3 veto in progress](docs/veto-room.jpg)

## Table of Contents

<details><summary>Click to expand</summary>

- [Features](#features)
- [Quick start](#quick-start)
- [Configuration](#configuration)
- [Usage](#usage)
- [Development](#development)
- [How it works](#how-it-works)
- [License](#license)

</details>

## Features

- **Formats:** VRS Bo1, Bo3 and Bo5, FACEIT Bo1, Bo3 and Bo5, Wingman Bo1, Bo3 and Bo5, and custom sequences with your own map list.
- **Wingman pool:** Cobblestone, Debris, Eldorado, Inferno, Nuke, Poseidon and Vertigo.
- **Separate links** for the admin, each team and spectators. Only the team whose turn it is can act.
- **Coin flip** to decide who starts, and **side selection** after each pick.
- **Turn timer.** When it runs out, a random map is banned or picked so the veto keeps moving.
- **Admin panel** with match history, reset and undo, map pool editing, and admin accounts with per-user permissions.
- **Discord webhook** that posts the veto summary when a match finishes.
- **Custom branding:** your organisation's name, logo and footer, set from the Cloudflare dashboard.

## Quick start

1. Click **Deploy to Cloudflare** above and sign in to Cloudflare.
2. When asked, set `ADMIN_PASSWORD` (at least 8 characters).
3. Click **Create and deploy**, then open the `*.workers.dev` address Cloudflare gives you.
4. Sign in at `/admin` with username `admin` and the password you set.

The [installation guide](docs/installation.md) covers every step in detail, including custom domains, updates and deploying from the command line.

## Configuration

Settings are Worker variables. Set them in the Cloudflare dashboard under **Workers & Pages → your Worker → Settings → Variables and Secrets**. Changes apply right away, without a rebuild.

| Name                     | Type   | Default                        | Purpose                                                                    |
| :----------------------- | :----- | :----------------------------- | :------------------------------------------------------------------------- |
| `ADMIN_PASSWORD`         | Secret | Random, printed in the logs    | Password for the first `admin` account. Only read when the app first runs. |
| `JWT_SECRET`             | Secret | Generated and stored           | Key used to sign admin sessions.                                           |
| `BRAND_NAME`             | Text   | None                           | Organisation name. Shown in the page title and Discord messages.           |
| `BRAND_LOGO_URL`         | Text   | `/brand/logo.svg`              | Logo and favicon. A path inside the app or an `https://` URL.              |
| `BRAND_FOOTER`           | Text   | `BRAND_NAME` or `CS2 Map Veto` | Footer text, for example `Acme Esports \| contact@acme.gg`.                |
| `BRAND_DESCRIPTION`      | Text   | Generic description            | Text for search engines and link previews.                                 |
| `BRAND_FINISHED_MESSAGE` | Text   | `VETO COMPLETED`               | Shown when a veto is complete, for example where to find the server IP.    |
| `BRAND_GITHUB_URL`       | Text   | This project on GitHub         | GitHub link in the footer. Set to `none` to hide it.                       |
| `BRAND_WEBSITE_URL`      | Text   | None                           | Link to your website in the footer, for example `https://acme.gg`.         |

See [Branding](docs/installation.md#branding) for an example.

## Usage

![Creating a match](docs/create-match.jpg)

1. Open the site, enter both team names and choose a format.
2. Copy the three links: one for each team and one for the admin. Anyone else with the match address is a spectator.
3. Each team opens its own link. The page shows whose turn it is and updates live for everyone.
4. When the veto ends, the result stays in the match history, and the Discord webhook posts a summary if you set one.

Admins can reset a match or undo the last step from the admin panel at `/admin`.

## Development

Requires Node.js 18 or later.

```sh
npm install        # installs Wrangler
npm run build      # builds the React app into client/build
npm run dev        # runs the Worker locally on http://localhost:8787
```

For live reload while editing the interface, keep `npm run dev` running and start the React dev server in a second terminal with `npm run dev:client`. It runs on port 3000 and talks to the Worker on port 8787.

To choose the local admin password, copy `.dev.vars.example` to `.dev.vars` and set `ADMIN_PASSWORD` before the first run. Otherwise the generated password is printed in the terminal.

## How it works

```text
client/              React app, served as static files
  src/realtime.js    WebSocket client with reconnect and keep-alive
  src/branding.js    Reads the branding injected by the Worker
worker/
  index.js           Routes /api and /ws to the Durable Object, injects branding into pages
  hub.js             VetoHub Durable Object: rooms, veto rules, REST API, accounts, timers
  brand.js           Branding settings and HTML rewriting
  crypto.js          Session tokens (HS256) and password hashing (PBKDF2)
  discord.js         Discord webhook messages
wrangler.jsonc       Cloudflare configuration
```

All matches, accounts and settings live in a single Durable Object with its own SQLite database. Live updates use hibernatable WebSockets, and turn timers use Durable Object alarms, so they keep running across restarts.

## License

[MIT](LICENSE)
