# GHCR Deployer

Watches Docker images on the GitHub Container Registry and redeploys your containers when a new release appears.

Hono + Hono RPC, Prisma + SQLite, React + React Query, Tailwind, shadcn-style components.

## Run

The compose file does not publish a port. It joins the external Docker network `proxy`, which your nginx container must also be on.

```sh
docker network create proxy   # once, if it does not exist yet
cp .env.example .env          # set APP_PASSWORD and ENCRYPTION_KEY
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
3. **Packages**: choose **Set up deployment**. Upload a compose file and, if you need one, a `.env` file. Tick the variables that are secrets.
4. **Settings**: choose how often to check for new releases (minimum 1 minute).
5. **Deployments**: deploy, check now, switch auto deploy on, open **Files** to change the compose file or variables, or open **Other releases** to deploy any version.

A "release" here means a new image in GHCR, not a GitHub Release entry. Each deployment follows one of:

| Rule | Picks |
| --- | --- |
| A tag (default `latest`) | the image that tag points to now |
| Highest version number | the highest semver tag, ignoring pre-releases |
| Most recently published | the newest tagged image |

## Compose file and .env

- The compose file is run with `docker compose`, using the stack name as project name. To take over a stack that already runs, use its project name, so its volumes are reused.
- One service runs the package. Its `image` and `build` are ignored. With several services you choose which one; the others run as written and their images must be public or already on the host.
- External networks and volumes are used as declared. They must already exist.
- Only the two files are uploaded, so relative paths (`./config`, `~/data`) and extra `env_file`s do not work. Use named volumes or absolute host paths.
- `.env` works as usual: a variable reaches a container only through `${NAME}` or `env_file: .env`.
- Variables marked secret are never sent back to the browser; you can only replace them. They are hidden in error messages and logs shown by the app, but anyone with access to the Docker host can see them with `docker inspect`.

## How redeploy and rollback work

1. Pull the new image by digest. If this fails, nothing is touched.
2. Run `docker compose up` with that image. A container with the needed name that Compose did not create is renamed to `<name>-previous-<time>` first.
3. Wait for the healthcheck to pass or, without one, for 10 seconds with no exit or restart.
4. If it fails, run the files of the last successful deploy with the previous image again, or restore the renamed container.

A release that failed is not retried automatically. Deploying a version other than the tracked latest turns auto deploy off. Saved file changes apply on the next deploy (**Apply changes**).

## Good to know

- **Security:** access to the Docker socket is equivalent to root on the host. Keep the app private.
- Tokens, compose files and variables are encrypted with `ENCRYPTION_KEY`. Without it, a key file in the data volume is used, which protects nothing from someone who can read the volume. Setting the key later re-encrypts existing data on the next start.
- Redeploying means a short downtime. Rollback restores containers, **not data** changed by the new version, such as database migrations.
- **Upgrading from 1.1:** the old form settings are removed. Upload a compose file for each deployment (**Files**) before it can be deployed again; running containers are not touched until then.
- If the host dies mid-deploy, rename any `-previous-` container back by hand.
- The app refuses to redeploy itself. It manages the one Docker host it runs on.

## Develop

Needs Node 22 and Docker with the Compose plugin.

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
