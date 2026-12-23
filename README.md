# GHCR Deployer

Watches Docker images on the GitHub Container Registry and redeploys your containers when a new release appears.

Hono + Hono RPC, Prisma + SQLite, React + React Query, Tailwind, shadcn-style components.

## Run

The compose file does not publish a port. It joins the external Docker network `proxy`, which your nginx container must also be on.

```sh
docker network create proxy   # once, if it does not exist yet
cp .env.example .env          # set APP_PASSWORD
docker compose up -d --build
```

Point nginx at `http://ghcr-deployer:3000`:

```nginx
server {
    listen 443 ssl;
    server_name deployer.example.com;
    # ssl_certificate ...

    location / {
        resolver 127.0.0.11 valid=10s;   # Docker DNS, so nginx starts even if the app is down
        set $upstream http://ghcr-deployer:3000;
        proxy_pass $upstream;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

`COOKIE_SECURE=true` is the default, so the login cookie is only sent over HTTPS. Serve the app over HTTPS, as above. Over plain `http://` the login will appear to succeed but you'll be sent back to the login page. Set `COOKIE_SECURE=false` only on a trusted network.

## Use

1. **Tokens**: add one or more *classic* tokens with `read:packages` (plus `repo` to list private repositories).
2. **Repositories**: tick the repositories you care about and save.
3. **Packages**: choose **Set up deployment**. Pick an existing container or enter settings for a new one.
4. **Settings**: choose how often to check for new releases (minimum 1 minute).
5. **Deployments**: deploy, check now, switch auto deploy on, or open **Other releases** to deploy any version.

A "release" here means a new image in GHCR, not a GitHub Release entry. Each deployment follows one of:

| Rule | Picks |
| --- | --- |
| A tag (default `latest`) | the image that tag points to now |
| Highest version number | the highest semver tag, ignoring pre-releases |
| Most recently published | the newest tagged image |

## How redeploy and rollback work

1. Pull the new image by digest. If this fails, nothing is touched.
2. Stop the running container and rename it to `<name>-previous-<time>`.
3. Create the new one with the same settings. Values that only came from the old image (env, command, labels) are dropped so the new image's defaults apply.
4. Wait for the healthcheck to pass or, without one, for 10 seconds with no exit or restart.
5. On success remove the old container. Otherwise remove the new one and restore the old one.

A release that failed is not retried automatically. Deploying a version other than the tracked latest turns auto deploy off.

## Good to know

- **Security:** access to the Docker socket is equivalent to root on the host. Keep the app private.
- Tokens are encrypted with a key in the data volume (or `APP_SECRET`). Anyone who can read both can decrypt them.
- Redeploying means a short downtime. Rollback restores the container, **not data** changed by the new version, such as database migrations.
- Docker Compose services: the container is replaced, but your compose file still names the old image, so a later `docker compose up` can switch back.
- Settings entered in the form are used only when the container does not exist. An existing container's settings win.
- If the host dies mid-deploy, rename the `-previous-` container back by hand.
- The app refuses to redeploy itself. It manages the one Docker host it runs on.

## Develop

Needs Node 22.

```sh
npm install
npm run db:generate
npm run db:deploy
cp .env.example .env        # set APP_PASSWORD
npm run dev:server          # API on :3000
npm run dev:web             # UI on :5173
```

`npm run build && npm test` runs an end-to-end test against your local Docker (needs gcc), using a fake GitHub API and registry. It creates and removes containers named `ghcrd-e2e*`.

## Release

`npm run release` bumps the version from the conventional commits since the last tag (git-cliff), updates `package.json`, `package-lock.json` and `CHANGELOG.md`, then commits and tags `vX.Y.Z`. Force a level with `npm run release -- minor`, or preview with `-- --dry-run`. Push with `git push --follow-tags`: the tag triggers `.github/workflows/docker-publish.yml`, which publishes `ghcr.io/<owner>/<repo>` with the tags `X.Y.Z`, `X.Y` and `latest`.

| Variable | Default | |
| --- | --- | --- |
| `CHECK_INTERVAL_SECONDS` | 300 | starting value for how often GitHub is polled (minimum 60). Change it later in the Settings tab |
| `DISABLE_SCHEDULER` | false | `true` turns background checks off completely |
| `STABLE_SECONDS` | 10 | how long a container without a healthcheck must stay up |
| `HEALTH_TIMEOUT_SECONDS` | 120 | how long to wait for a healthcheck |
| `GITHUB_API_URL` / `REGISTRY` | github.com / ghcr.io | override the endpoints |
