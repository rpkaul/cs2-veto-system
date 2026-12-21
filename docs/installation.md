# Installation guide

This guide covers deploying CS2 Map Veto to Cloudflare, setting up a custom domain and branding, keeping it up to date, and running it on your own computer.

## Table of Contents

<details><summary>Click to expand</summary>

- [Requirements](#requirements)
- [Deploy with the button](#deploy-with-the-button)
- [First login](#first-login)
- [Custom domain](#custom-domain)
- [Branding](#branding)
- [Discord notifications](#discord-notifications)
- [Updating](#updating)
- [Deploy from the command line](#deploy-from-the-command-line)
- [Local development](#local-development)
- [Limits and costs](#limits-and-costs)
- [Troubleshooting](#troubleshooting)

</details>

## Requirements

- A Cloudflare account. The free plan works.
- A GitHub or GitLab account. The deploy button copies the project into it.
- Node.js 18 or later, only if you deploy from the command line or develop locally.

## Deploy with the button

1. Open the [project page](https://github.com/rpkaul/cs2-veto-system) and click **Deploy to Cloudflare**.
2. Sign in to Cloudflare and connect your GitHub or GitLab account when asked.
3. Choose a name for the repository and the Worker, or keep the defaults.
4. Under **Variables and Secrets**, set `ADMIN_PASSWORD` to a password of at least 8 characters. You can leave it empty and use the generated one instead (see [First login](#first-login)).
5. Click **Create and deploy**.

Cloudflare copies the project into your account, builds it and creates the storage it needs. When it finishes, it shows the address of your site, for example `https://cs2-veto-system.<your-subdomain>.workers.dev`.

Every push to your copy of the repository is built and deployed again automatically.

## First login

1. Open `/admin` on your site, for example `https://cs2-veto-system.<your-subdomain>.workers.dev/admin`.
2. Sign in with username `admin` and your `ADMIN_PASSWORD`.

If you left `ADMIN_PASSWORD` empty, or it was shorter than 8 characters, a random password was created the first time the site was opened. To find it:

1. Open the Cloudflare dashboard and go to **Workers & Pages → your Worker → Logs**.
2. Look for the line that starts with `[SETUP] Admin account created`.

The site asks you to change a generated password on first login. The password is shown only once, so if you lose it before signing in, see [Troubleshooting](#troubleshooting).

`ADMIN_PASSWORD` is only read when the first account is created. To change the password later, use **Change Password** in the admin panel. More admin accounts, each with their own permissions, can be added from **User Management**.

## Custom domain

To serve the site from your own domain, for example `veto.example.com`:

1. Add the domain to your Cloudflare account if it isn't there yet.
2. Go to **Workers & Pages → your Worker → Settings → Domains & Routes**.
3. Click **Add → Custom domain**, enter the hostname and confirm.

Cloudflare creates the DNS record and the HTTPS certificate. The site is usually reachable within a few minutes. The `workers.dev` address keeps working.

## Branding

By default the site uses a neutral name and logo. To show your own, add these variables under **Workers & Pages → your Worker → Settings → Variables and Secrets**, using the type **Text**:

| Name                     | Example                                                   |
| :----------------------- | :-------------------------------------------------------- |
| `BRAND_NAME`             | `Acme Esports`                                            |
| `BRAND_LOGO_URL`         | `https://acme.gg/logo.png` or `/brand/acme.png`           |
| `BRAND_FOOTER`           | `Acme Esports \| contact@acme.gg`                         |
| `BRAND_DESCRIPTION`      | `Map veto for Acme Esports tournaments`                   |
| `BRAND_FINISHED_MESSAGE` | `VETO COMPLETED, CHECK YOUR DISCORD ROOM FOR THE SERVER`  |
| `BRAND_GITHUB_URL`       | `https://github.com/acme/veto` or `none` to hide the link |
| `BRAND_WEBSITE_URL`      | `https://acme.gg`                                         |

Click **Deploy** after saving. The new branding shows on the next page load. Redeploys keep these values.

The footer can link to your website and ends with a GitHub link to this project. Set `BRAND_WEBSITE_URL` to add the website link. Point `BRAND_GITHUB_URL` at your own copy of the code, or set it to `none` to remove the GitHub link.

The logo is used in the app and as the browser tab icon. It can be:

- A full `https://` address of an image hosted anywhere.
- A path to an image inside the project. Put the file in `client/public/brand/`, for example `client/public/brand/acme.png`, push the change, and set `BRAND_LOGO_URL` to `/brand/acme.png`.

A square image of at least 256 by 256 pixels works best.

## Discord notifications

The site can post a summary to Discord when a veto finishes.

1. In Discord, open **Server Settings → Integrations → Webhooks** and create a webhook for the channel you want. Copy its URL.
2. To send every match to that channel, paste the URL under **Discord webhook** in the admin panel, click **Save**, then **Test** to check that a message arrives.
3. To send a single match to a different channel, paste a webhook URL in the **Discord webhook** field when creating that match.

## Updating

If you used the deploy button, your copy of the project is a separate repository. To get new versions:

1. On GitHub, open your copy and click **Sync fork** if it was created as a fork. Otherwise pull the changes from this repository into yours with Git.
2. Push to your main branch. Cloudflare builds and deploys it automatically.

Your matches, accounts, settings and branding are kept across updates.

## Deploy from the command line

Use this if you prefer not to connect a Git account to Cloudflare.

```sh
git clone https://github.com/rpkaul/cs2-veto-system.git
cd cs2-veto-system
npm install
npx wrangler login
npm run build
npm run deploy
```

Set the admin password before anyone opens the site:

```sh
npx wrangler secret put ADMIN_PASSWORD
```

If your Cloudflare login has access to more than one account, Wrangler asks which one to use. You can also set `CLOUDFLARE_ACCOUNT_ID` before running the commands.

To deploy a new version later, pull the changes and run `npm run build` and `npm run deploy` again.

## Local development

```sh
npm install
npm run build
npm run dev
```

The site runs on `http://localhost:8787` with its own local storage, separate from your live site. To choose the local admin password, copy `.dev.vars.example` to `.dev.vars` and set `ADMIN_PASSWORD` before the first run. Otherwise the generated password is printed in the terminal.

To work on the interface with live reload, keep `npm run dev` running and start the React dev server in a second terminal:

```sh
npm run dev:client
```

It opens on `http://localhost:3000` and connects to the Worker on port 8787. Branding from Worker variables isn't applied in this mode. The defaults from `client/src/branding.js` are used instead.

## Limits and costs

The free Workers plan covers typical tournament use. It includes 100,000 requests a day, and static files such as scripts and map images don't count toward that limit. Durable Objects on the free plan use SQLite storage, which this project uses. See [Cloudflare's pricing](https://developers.cloudflare.com/workers/platform/pricing/) for current numbers.

## Troubleshooting

**I lost the generated admin password.**
Open the Worker logs from around the time the site was first opened, as described in [First login](#first-login). If the logs are gone, another super admin can reset it from **User Management** in the admin panel. There is no recovery path when the only super admin is locked out, so create a second super admin once you're signed in.

**`npm run dev` fails with `SQLITE_CANTOPEN` on Windows.**
The path to the project folder is too long for Windows. Move the project to a shorter path, such as `C:\dev\cs2-veto-system`, or keep local data elsewhere:

```sh
npx wrangler dev --persist-to C:/tmp/veto-data
```

**The page still shows the old branding.**
Check that the variables are saved as **Text** and that you clicked **Deploy** after saving. Then reload the page.

**The deploy fails with an authentication error.**
Run `npx wrangler login` again, or check that `CLOUDFLARE_ACCOUNT_ID` points to the right account.
