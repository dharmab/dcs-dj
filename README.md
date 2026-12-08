# DCS DJ

Dynamic Internet Radio for DCS World servers.

![The DCS DJ web page, playing "Ice Cage" from Ace Combat 5 on the mission playlist of a personal stream](cover.webp)

A web application that watches what players are doing on a DCS World server
(via Tacview) and mixes a custom soundtrack to match the in-game action.

Deployable on Cloudflare Durable Workers, playing music stored in Cloudflare R2
Object Storage.

# How to Deploy

DCS DJ runs on three Cloudflare products:

- A **Worker** is a program that Cloudflare runs on its servers in response to
  web requests. DCS DJ's Worker serves the web page and music.
- A **Durable Object** is an instance of a class that runs inside the Worker
  and keeps its state between requests. It's like a tiny, ephemeral server
  backend. DCS DJ creates one Durable Object per DCS server. It connects to
  Tacview and tells each open web page which track to play.
- An **R2 bucket** is a container for files, similar to an Amazon S3 bucket.
  DCS DJ reads music and playlists from an R2 bucket.

**Wrangler** is Cloudflare's command-line tool for these products. It is
installed as a project dependency, so you run it with `bunx wrangler`.

## Prerequisites

- A Cloudflare account. Note that R2 requires a payment method on the account,
  even for usage within the free tier.
- [Bun](https://bun.sh), a Javascript runtime and toolkit.
- A DCS server with Tacview real-time telemetry enabled. The telemetry port
  (42674 by default) must be reachable from the internet. It may be password
  protected.
- Music files in Opus (`.opus` or `.ogg`) or WebM (`.webm`) format.
- Optional: a domain name on your Cloudflare account, to serve the site at an
  address such as `music.example.com`. The domain must use Cloudflare DNS.
  Without a domain, the site is served at
  `https://dcs-dj.<your-subdomain>.workers.dev`.

## Install Dependencies and Log In

```sh
bun install
bunx wrangler login
```

`wrangler login` opens a browser to authorize Wrangler on your Cloudflare
account. Run `bunx wrangler whoami` to print your account ID.

## Edit `wrangler.jsonc`

`wrangler.jsonc` is the deployment configuration. Change these fields:

- `account_id`: your Cloudflare account ID.
- `routes`: the address the site is served on.
  - With a domain: set `pattern` to the host name, such as
    `music.example.com`. Wrangler creates the DNS record and certificate on
    deploy.
  - Without a domain: delete `routes` and `"workers_dev": false`, and uncomment
    `"workers_dev": true`. The site is served at
    `https://dcs-dj.<your-subdomain>.workers.dev`.
- `r2_buckets[0].bucket_name`: the name of your R2 bucket. You will create this
  bucket in the next section. For now, choose a name and enter it here.
- `vars.SERVERS`: one entry per DCS server. The key is the server ID, which
  appears in the URL `/s/<server-id>/`. Server IDs contain only lowercase
  letters, digits, and hyphens, such as `my-squadron`. Each entry contains:
  - `name`: the name shown on the home page, such as `My Squadron`.
  - `tacviewHost` and `tacviewPort`: the address of Tacview real-time telemetry,
    such as `dcs.example.com` and `42674`.
  - `settings` (optional): overrides for the defaults in `src/config.ts`, such
    as `{ "peaceProbability": 0.5 }`.

`vars.SETTINGS` contains overrides for the defaults in `src/config.ts` that
apply to all servers.

For example, this configuration has two servers. On the first server, DCS DJ
plays the `peace` playlist on half of return flights. On both servers, DCS DJ
waits 20 seconds before it changes to a less intense playlist:

```jsonc
"vars": {
  "SERVERS": {
    "my-squadron": {
      "name": "My Squadron",
      "tacviewHost": "dcs.example.com",
      "tacviewPort": 42674,
      "settings": { "peaceProbability": 0.5 },
    },
    "training": {
      "name": "Training Server",
      "tacviewHost": "203.0.113.10",
      "tacviewPort": 42675,
    },
  },
  "SETTINGS": { "holdSeconds": 20 },
},
```

## Create the R2 Bucket and Upload Music

Create the bucket:

```sh
bunx wrangler r2 bucket create <bucket-name>
```

The bucket contains audio files and four playlists. Each playlist is an `.m3u8`
file in the `playlists/` folder:

```
<bucket-name>/
├── playlists/
│   ├── briefing.m3u8
│   ├── peace.m3u8
│   ├── mission.m3u8
│   └── dogfight.m3u8
├── Ace Combat 4 - Aquila.opus
└── ...
```

DCS DJ chooses a playlist for each player based on what the player is doing:

- `briefing`: the player is on the ground and stopped or taxiing. Use tracks
  that build anticipation for the mission.
- `mission`: the player is flying, and neither `dogfight` nor `peace` applies.
  Use general combat mission music here.
- `dogfight`: the player is in an intense within-visual-range (WVR) fight.
  Everybody gangsta until the sky starts chanting Latin.
- `peace`: the player is flying home, far from any enemies. DCS DJ
  plays `peace` on a random third of sorties and keeps playing `mission` on the
  rest. Use calm, relaxing tracks to end the sortie with a sense of sonder and
  wistfulness.

Example of what the .m3u8 playlists should look like:

```
#EXTM3U
Ace Combat 4 - Aquila.opus
Ace Combat 5 - The Unsung War.opus
```

Upload files with `wrangler`:

```sh
bunx wrangler r2 object put <bucket-name>/playlists/dogfight.m3u8 --file=dogfight.m3u8 --remote

for f in music/*.opus; do
  bunx wrangler r2 object put "<bucket-name>/$(basename "$f")" --file="$f" --remote
done
```

You can also upload files in the Cloudflare dashboard: go to **R2 Object
Storage**, select the bucket, and select **Upload**.

Note: playlist file changes take up to 10 minutes to take effect.

## Normalize Loudness

Tracks from different soundtracks are mastered at different loudness levels.
DCS DJ includes a tool to measure the loudness of each track and save that
info, so during playback, the music plays at a consistent volume.

To update the measurements, install [FFmpeg](https://ffmpeg.org), then run:

```sh
bun run measure-loudness <bucket-name> --upload
```

## Deploy

```sh
bun run deploy
```

Wrangler builds the client code, uploads the Worker, and prints the URL of the
site.

The origin repository is set up for CI/CD via GitHub Actions. If you fork this
repository on GitHub, GitHub Actions can deploy for you on each push to `main`,
if you provide a valid Cloudflare API key.

## Set Passwords

Each DCS server has up to two passwords, stored as Worker secrets:

- `ACCESS_PASSWORD_<ID>`: the password to open the web page.
- `TACVIEW_PASSWORD_<ID>`: the Tacview real-time telemetry password.

`<ID>` is the server ID in uppercase, with `-` replaced by `_`. For example, the
server ID `example-squadron` uses `ACCESS_PASSWORD_EXAMPLE_SQUADRON`.

```sh
bunx wrangler secret put ACCESS_PASSWORD_EXAMPLE_SQUADRON
# You will be prompted to type in the new web password
```
