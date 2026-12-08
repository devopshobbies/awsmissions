# AWSMissions Web UI

A browser front end for the existing game, packaged as a Docker container. It reuses the mission
content, scripts and LocalStack lifecycle from `engine/` unchanged.

## Run it (Docker)

Needs Docker with the Compose plugin on Linux.

```bash
git clone https://github.com/devopshobbies/awsmissions.git
unzip -o awsmissions-webui.zip -d awsmissions     # adds the web UI files
cd awsmissions
docker compose up --build                          # first run builds the image and pulls LocalStack
```

Open http://127.0.0.1:8080. Stop with `Ctrl+C` or `docker compose down`. Your progress and certificates
live in the `awsmissions-data` volume and survive restarts. `docker compose down -v` erases them.
Run it in the background with `docker compose up -d` and follow logs with `docker compose logs -f`.

You do not need `./install.sh` or a Python virtualenv for this path. Change the port by editing
`command: ["--port", "9000"]` under the service in `docker-compose.yml`.

Run either this UI or the terminal game (`./play.sh`), not both. They share one LocalStack container.

### How the pieces connect

```
Browser -> awsmissions-web container (127.0.0.1:8080)
              |  runs aws, setup.sh, validate.sh, the terminal shell
              |  docker CLI over the mounted /var/run/docker.sock
              v
        Docker daemon on the host -> awsmissions-localstack container (localhost:4566)
```

- `network_mode: host` makes `localhost:4566` mean the same thing inside the container as on the host,
  which is what all 196 mission scripts assume. That is why Linux is required (Docker Desktop on
  macOS and Windows does not support it the same way).
- The container needs the Docker socket because the game starts and resets LocalStack by running Docker
  commands. The terminal shell runs as the unprivileged user `player`, which is not in any docker group
  and cannot use the socket. The server process itself is root inside the container, and anything that can
  use the socket is effectively root on the host, so never expose port 8080 to other machines.
- The image contains AWS CLI v2, `jq`, `zip`, `curl`, `nano` and Python, so nothing needs installing on the host.

Without Docker you can still run `./play-web.sh` after `./install.sh`. That runs the server as a plain host process.

## What you get

- Dashboard with a "continue" call to action, XP, rank, certificates and per-module progress rings.
- `Ctrl+K` (or `Cmd+K`) search to jump to any of the 196 missions. Light and dark themes.
- Mission page with a Launch / Fix / Check step guide, briefing, progressive hints, reference solution and debrief.
- A real terminal (xterm.js on a server-side pseudo-terminal running bash): tab completion, history, `Ctrl+C`,
  `nano`, pipes, `jq`, variables. AWS endpoint, region and test credentials are preset, `awslocal` works,
  and `$EDITOR` is set so reference solutions paste as written. `Ctrl+C` copies when text is selected.
- File editor for the mission's helper files plus scratch files, in the terminal's starting directory so
  `file://policy.json` resolves. `Ctrl+S` saves.

## Layout controls

Hamburger button shows or hides the mission list (a slide-over drawer on narrow screens). Drag the dividers to
resize (double-click resets, arrow keys work when focused). "Hide instructions", "Collapse header" and "Focus"
give the terminal more room. Choices are remembered, and the terminal refits and tells the shell its new size.
Terminal sessions end when you reset or switch missions or reload the page. "New shell" or Enter after `exit` restarts one.

## Differences from the terminal engine

- The terminal sandbox copies only six hard-coded filenames. 17 reference solutions point at `file://` files it
  never copies. The web UI copies every helper file. 6 more solutions (war games) name a file that exists nowhere,
  so use "+ New file" in the Files tab.
- 13 reference solutions use `$(aws ...)` or a pipe, which the engine's `aws`-only prompt cannot run.
- Passing a mission does not instantly rebuild the next environment. Time per level counts from launch.

## Security model

The server binds to 127.0.0.1 and treats every request as hostile until proven local: Host must be localhost
(DNS rebinding), mutating requests need a local Origin and `application/json` (cross-site forms), and the
terminal WebSocket must come from exactly the page this server served. Scripts load only from this server;
styles allow `'unsafe-inline'` because xterm.js injects `<style>` elements. A shell exists only for a launched
mission and is killed on disconnect, relaunch and server exit.

## Vendored libraries

`webui/static/vendor/` holds xterm.js 5.5.0 and its fit addon 0.10.0 (MIT, from npm), pinned and served locally.

## Known limits

- Verified outside Docker on Linux against a moto-based stand-in for LocalStack: terminal, resizing, layout,
  themes, search, mobile layout, privilege drop and the check flow. The Docker image build and a real
  LocalStack container were not run in the environment this was written in.
- Not tested on macOS.
