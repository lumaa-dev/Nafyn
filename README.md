<div align="center">
    <img src="./.github/NafynBg.png" width=200 />
    <hr />
</div>

**Nafyn** - self-hosted music service. Download music from Soulseek, then play it through the built-in web player, any Subsonic-compatible app, or a third-party app via the Nafyn API.

Multi-user: separate libraries and separate permissions per user. Users request songs (matched via MusicBrainz), Nafyn fetches them through Soulseek (via [slskd](https://github.com/slskd/slskd)), checks that the file really is the requested song, tags it, and adds it to the requester's library.

## Features

- **Search and request** albums and tracks from MusicBrainz: pick albums, artists or tracks, and type.
- **Verified downloads**: every file is fingerprinted and checked against the requested recording before it enters a library.
- **Web player** with queue, history, lyrics, crossfade, animated album covers and an immersive Now Playing view; **playlists** (shared or private); manual import of audio files you already own (**Import music**: MP3, FLAC, M4A and more, with your own metadata and cover).
- **Playlist imports** from other services (for example Apple Music, through the [iOS app](https://github.com/lumaa-dev/NafynApp)): a whole playlist is resolved and requested in the background.
- **Upcoming releases**: unreleased albums show a countdown and a "Notify me" toggle instead of a Request button.
- **[Nafyn Unity](#nafyn-unity)**: control playback on one device from another.
- **[Discord Rich Presence](#discord-rich-presence)**: show what you are playing on your Discord account.
- **[Subsonic API](#subsonic-api)** for third-party players, and a documented REST API for everything else.
- **[Notifications](#notifications)**: webhooks (Discord, Slack, ntfy, Gotify, generic JSON) and Apple push notifications, Live Activities included, through the [Nafyn iOS app](https://github.com/lumaa-dev/NafynApp).
- **[Listening insights](#listening-insights-and-the-highlight-reel)** ("Your Music Year"): opt-in monthly and yearly summaries picked from a month/year selector (the year opens on December 1st, with a countdown from November 1st), a Replay Mix, a year-end story and a shareable **Highlight Reel** video.
- **[Personalized recommendations](#personalized-recommendations)**: up to 10 daily mixes, one per way you listen (a genre, a decade, a mood, a time of day), mixing your music with suggestions from the public catalogue, and a **Discover** page ranked by a contextual bandit that learns from what you play. On by default, one switch to turn it off.
- **[Passkeys](#passkeys)**, revocable sessions, and the tooling to run the instance within the GDPR (see [Privacy & GDPR](#privacy--gdpr)).
- English and French interface.

## Contents

- [How it works](#how-it-works)
- [How to setup](#how-to-setup)
- [Settings](#settings)
- [Permissions](#permissions)
- [Search](#search)
- [Playlist imports](#playlist-imports)
- [Listening insights and the Highlight Reel](#listening-insights-and-the-highlight-reel)
- [Video toolkit](#video-toolkit)
- [Personalized recommendations](#personalized-recommendations)
- [Notifications](#notifications)
- [Passkeys](#passkeys)
- [Two-factor codes and passwords](#two-factor-codes-and-passwords)
- [Privacy & GDPR](#privacy--gdpr)
- [Nafyn Unity](#nafyn-unity)
- [Discord Rich Presence](#discord-rich-presence)
- [Subsonic API](#subsonic-api)
- [Nafyn API](#nafyn-api)
- [Tech stack](#tech-stack)
- [Development](#development)
- [License](#license)

## How it works

1. User requests a track/album via MusicBrainz search (title, artist, etc).
2. Nafyn finds match on Soulseek network through [slskd](https://github.com/slskd/slskd) (self-hosted Soulseek client with HTTP API).
3. Download queued and tracked, with progress streamed to the browser over a WebSocket (`/ws/downloads`).
4. Finished file verified against the requested MusicBrainz recording — makes sure the download actually matches, not a mislabeled file. Verification never trusts anything stored or supplied: any existing AcoustID UUID, tag or reported length is ignored. Nafyn always regenerates a Chromaprint fingerprint (`fpcalc`) and measures the duration from the audio itself, queries the AcoustID API with exactly those two values, then filters and scores *all* the returned candidates — score threshold, duration tolerance against the measured length, ranking, and recording-ID comparison that understands merged MusicBrainz IDs and the same song entered twice — instead of looking for one ID. A file is refused when AcoustID confidently names a different song, or when it doesn't match and its measured length is off from MusicBrainz'. A refused or failed download is removed everywhere: the temp copy, the file in slskd's downloads folder, its transfer record and the folders that empties.
5. The file is retagged with the MusicBrainz metadata (remuxed with ffmpeg, no re-encode), stored once under `music/`, and added to that user's library. A track downloaded by one user is shared with the others as a single physical file: each user's access is their own library entry, and the file is only deleted when nobody references it any more.

The same song is never downloaded twice for the same person: a request for something already in the library (matched by MusicBrainz ID, ISRC, or title + artist + length, so merged or duplicated MusicBrainz entries and manual imports count) is refused, and an album that is only partly owned fetches just its missing tracks.

Auth: JWT-based (`jsonwebtoken`), passwords hashed with `bcrypt`, or [passkeys](#passkeys) instead of a password entirely. Each user has own library + permission set ([`server/entity/Permission.ts`](server/entity/Permission.ts)).

Storage: MySQL (`mysql2`). The database is created on first boot and every table is created automatically; later versions upgrade an existing database through ordered migrations in [`server/core/migrations.ts`](server/core/migrations.ts).

Note: slskd itself only exposes its own local downloads folder, not file bytes over HTTP — so `SOULSEEK_DOWNLOADS_PATH` must be a path Nafyn can read directly (local disk, or mounted SMB/NFS share if slskd runs elsewhere).

## How to setup

Requires:

- a **MySQL** (or MariaDB) server - the database itself is created on first boot
- a running [slskd](https://github.com/slskd/slskd) instance, with a dedicated Soulseek account
- an **AcoustID API key** (free, at [acoustid.org/my-applications](https://acoustid.org/my-applications))
- when not using Docker: Node 22+ or Bun, plus `fpcalc` (Chromaprint) on the `PATH`. `ffmpeg` is bundled (`ffmpeg-static`).

### Docker (recommended)

The image is built from the [`Dockerfile`](Dockerfile) and published to `ghcr.io/lumaa-dev/nafyn` (`latest` follows `main`, release tags follow `v*`). It already contains `fpcalc`.

```bash
docker run -d --name nafyn -p 3000:3000 \
  --env-file .env \
  -v ./music:/app/music \
  -v ./data:/app/.data \
  -v /path/to/slskd/downloads:/slskd-downloads:ro \
  ghcr.io/lumaa-dev/nafyn:latest
```

- `MYSQL_HOST` must be reachable from inside the container, and `SOULSEEK_DOWNLOADS_PATH` must be the path of slskd's downloads folder *as seen inside the container* (`/slskd-downloads` above).
- The container runs as the `node` user (uid 1000): the `music` and `data` folders must be writable by it. If a folder was created earlier by another user and Nafyn complains about it, delete that folder and let Nafyn recreate it.
- The image listens on port 3000 and has a health check on `/`.

### From source

1. Copy env template and fill in values:

```bash
cp .env.example .env
```

2. Install dependencies:

```bash
# bun (recommended, lockfile committed)
bun install

# npm
npm install
```

3. Check the configuration (prints what is missing or wrong, never a value):

```bash
bun run check:env
```

4. Run dev server (`http://localhost:3000`):

```bash
bun run dev
# or
npm run dev
```

5. Production build:

```bash
bun run build
node .output/server/index.mjs   # or: bun run preview, for a local preview
```

### First login

The first account to register becomes the administrator. After that, registration is either open or by invitation link, which an administrator switches under **Settings**. Nafyn also logs configuration problems at every boot (silence with `NAFYN_ENV_CHECK=false`).

## Settings

Configured via environment variables (see `.env.example`):

| Variable | Purpose |
|---|---|
| `JWT_SECRET` | Signs/verifies auth JWTs and encrypts two-factor secrets and Discord tokens. Long, random, private. Changing it signs everyone out, disconnects every Discord account and breaks every two-factor setup, see [Two-factor codes and passwords](#two-factor-codes-and-passwords). |
| `SOULSEEK_HOST` | URL of slskd instance (default `http://127.0.0.1:5030`). |
| `SOULSEEK_USERNAME` / `SOULSEEK_PASSWORD` | Login for slskd web UI — use dedicated/throwaway account, never personal Soulseek login. |
| `SOULSEEK_DOWNLOADS_PATH` | Local, readable path to slskd's downloads directory. |
| `ACOUSTID_API_KEY` | Verifies downloaded audio matches requested MusicBrainz recording. |
| `NAFYN_ACOUSTID_MIN_SCORE` | Minimum AcoustID score (0–1) for a candidate to count. Default `0.7`. |
| `NAFYN_ACOUSTID_DURATION_TOLERANCE` | Seconds a candidate's length may differ from the measured audio. Default `5`. |
| `NAFYN_ACOUSTID_MAX_ALIAS_LOOKUPS` | Merged-away MusicBrainz IDs looked up per file. Default `3`. |
| `MYSQL_HOST` / `MYSQL_PORT` / `MYSQL_USER` / `MYSQL_PASSWORD` / `MYSQL_DATABASE` | MySQL connection. The database is created on first boot if it doesn't exist. |
| `MYSQL_POOL_SIZE` | Most database connections kept open (default `20`). |
| `NAFYN_LOOP_WATCH` | Set `false` to stop the server logging `[perf] the event loop was blocked for N ms` when something keeps it from answering for more than half a second. |
| `UV_THREADPOOL_SIZE` | Node's worker threads for file reads, DNS, bcrypt and image work (Node's default is `4`; the Docker image sets `16` so streaming, downloads and logins don't queue behind each other). Must be set in the environment before Node starts. |
| `NAFYN_SLSKD_MAX_CONCURRENT_SEARCHES` / `NAFYN_SLSKD_SEARCH_INTERVAL_MS` | Soulseek search pacing: searches in flight (default `3`) and the minimum gap between starts (default `1000` ms). Bursts get throttled by the Soulseek server, and a throttled search looks exactly like "nobody shares this". |
| `NAFYN_DOWNLOAD_COOLDOWN_SECONDS` | Pause between one download request ending and the next queued one starting (default `7`, `0` = none). Back-to-back requests get throttled by Soulseek, failing a chain of requests whose songs are fine. |
| `NAFYN_MAX_ACTIVE_REQUESTS_PER_USER` | Requests one account may have waiting or in the pipeline at once. Default `500`; past it, requests answer `429`. |
| `THEAUDIODB_API_KEY` | TheAudioDB key for artist bios and pictures (artist page, search results, Subsonic's `getArtistInfo2`). Defaults to `123`, TheAudioDB's free public key (30 requests a minute); a paid key lifts the limit. |
| `DOMAINS_WHITELIST` | Comma-separated hostnames exempt from the login/register rate limits. Leave empty unless you specifically need it — every entry is an IP that can brute-force passwords freely. |
| `TRUST_PROXY` | Number of reverse proxies in front of Nafyn (nginx/Caddy/Traefik/Cloudflare). `0` (default) when Nafyn is directly exposed. Gates whether `X-Forwarded-For` is trusted at all — wrong in either direction breaks or defeats rate limiting, see [`server/utils/clientIp.ts`](server/utils/clientIp.ts). |
| `NAFYN_PUBLIC_OPENAPI` | Set `true` to publish the auto-generated [OpenAPI](#nafyn-api) spec + Scalar docs UI in production. Off by default — the spec enumerates every endpoint, parameter and auth requirement to anonymous visitors. |
| `NAFYN_PRIVACY_CONTROLLER` | Name of the person/organisation running the instance — the data controller. Shown on `/privacy`. Optional, but see [Privacy & GDPR](#privacy--gdpr): leaving it empty means the notice tells visitors nobody was named. |
| `NAFYN_PRIVACY_CONTACT` | How to reach that person about data requests (email, URL, anything actionable). Shown on `/privacy`. |
| `NAFYN_LRCRED_CONTACT` | An email address of yours, sent in the User-Agent of [lrc.red](https://lrc.red/api) lyrics requests: lrc.red is free on the condition that clients say who they are and how to reach them. Unset, `NAFYN_PRIVACY_CONTACT` is used when it is an email address; with neither, lyrics from lrc.red are off. |
| `NAFYN_RETENTION_SCHEDULER` | Set `false` to stop this replica running the data-retention sweeps. At least one replica must run them — they are what stops data being kept longer than it is needed. |
| `NAFYN_IMPORT_WORKER` | Set `false` to stop this replica resuming interrupted [playlist imports](#playlist-imports) at boot. |
| `NAFYN_PUBLIC_URL` | Public URL of the instance (`https://music.example.com`). Used for "Open in Nafyn" links in webhooks and push notifications; without it they carry no link. Also the address Discord sends users back to, see [Discord Rich Presence](#discord-rich-presence). |
| `DISCORD_CLIENT_ID` / `DISCORD_CLIENT_SECRET` | The Discord application behind [Discord Rich Presence](#discord-rich-presence). Leave both empty to switch it off. |
| `NAFYN_WEBHOOK_ALLOW_PRIVATE` | Set `true` to let *instance* webhooks (never personal ones) target LAN addresses and plain `http`. See [Notifications](#notifications). |
| `APN_KEY_ID` / `APN_TEAM_ID` / `APN_BUNDLE_ID` / `APN_KEY_DIR` / `APN_PRODUCTION` | Apple Push Notifications for the [iOS app](https://github.com/lumaa-dev/NafynApp). Leave key and team ids empty to switch APNs off. See [Notifications](#notifications). |
| `FCM_SERVICE_ACCOUNT_FILE` | Path of the Firebase service-account key (JSON) used to push to the Android app (FCM). Leave empty to switch FCM off. See [Notifications](#notifications). |
| `NAFYN_NOTIFICATION_SCHEDULER` | Set `false` to stop this replica running the release-countdown scheduler. Safe on several replicas. |
| `NAFYN_ENV_CHECK` | Set `false` to silence the configuration report logged at boot. `bun run check:env` prints it on demand. |
| `NAFYN_SEARCH_*` | How strictly [playlist imports](#playlist-imports) match a track or album to MusicBrainz, all optional. The search page does not use them. Listed in [`.env.example`](.env.example). |
| `NAFYN_UNITY_ENABLED` | Set `false` to turn [Nafyn Unity](#nafyn-unity) off outright. Needed when running more than one replica behind a load balancer — the live registry is in-process. |
| `NAFYN_UNITY_SCHEDULER` | Set `false` to stop this replica running the session-cleanup job. |
| `NAFYN_INSIGHTS_SCHEDULER` | Set `false` to stop this replica running the listening-insights rollup/snapshot/reel jobs. |
| `NAFYN_REC_ENABLED` | Set `false` to switch [personalized recommendations](#personalized-recommendations) off for the whole instance (no mixes, no Discover page, no calls to ListenBrainz). |
| `NAFYN_REC_SCHEDULER` | Set `false` to stop this replica running the recommender's jobs. Run them on **one** replica only: it keeps the ranking models' online updates in memory before saving them. |
| `NAFYN_REC_*` | Tunables of the recommender (mix length, familiar/new balance, refresh cadence, bandit policy and exploration coefficient λ, exploration schedule, reward threshold, offline-evaluation gate, retention), all optional. Listed in [`.env.example`](.env.example). |

Some behaviour is tuned per install from the `app_settings` table instead of the environment, so it can change without a redeploy. Relevant to data retention: `insights.rawEventRetentionDays` (default `1095` — three years of raw play events; `0` keeps them forever) and `retention.recentlyPlayedDays` (default `180`). The listening-insights ranking weights live there too — see [`server/core/insightsConfig.ts`](server/core/insightsConfig.ts).

## Permissions

Each user has a set of permissions (a bitfield stored on the account, [`server/entity/Permission.ts`](server/entity/Permission.ts)), not a role:

| Permission | Allows |
|---|---|
| `REQUEST_ALBUMS` / `REQUEST_TRACKS` | Request albums / single tracks. New accounts get both. |
| `AUTOACCEPT_ALBUMS` / `AUTOACCEPT_TRACKS` | Requests start downloading at once instead of waiting for a manager. |
| `MANAGE_REQUESTS` | Accept or deny waiting requests, delete finished ones. |
| `MANAGE_ACCOUNTS` | Edit accounts strictly below this level (never another account manager, never an admin). |
| `MANAGE_MUSIC` | Edit any track's metadata, and see everyone's library and file sizes. |
| `MANAGE_WEBHOOKS` | Create and edit instance-wide webhooks. |
| `ADMIN` | Everything. Always the highest bit. |

Nobody edits their own account through the account-management screen, admin included: your own profile is under **Settings → Profile**. Nothing that is not released yet can be requested, by anyone.

## Search

Pick what to look for - **albums, artists or tracks** - and type. `GET /api/v1/search?q=&filter=album|artist|track` ([`server/utils/musicbrainzSearch.ts`](server/utils/musicbrainzSearch.ts)) sends the text as typed to MusicBrainz' own search of that kind (release-group, artist or recording) and returns the answer as is, in MusicBrainz' order. `filter` defaults to `album`; `limit` (20, at most 50) and `offset` page through the results. Typing an ISRC (hyphens allowed) instead returns the track or tracks carrying that code, whatever type is picked.

`bun run test` runs everything under `tests/` without network. `bun run search:record [case | fixture]` re-records the MusicBrainz responses the import matcher is tested against from the live API.

## Playlist imports

A client can hand Nafyn a whole playlist from another service (Apple Music, through the [iOS app](https://github.com/lumaa-dev/NafynApp)) with `POST /api/v1/import`: up to 1000 tracks, each with title, artist and optionally ISRC, album and duration. It needs `REQUEST_TRACKS`, returns at once, and one import runs per user at a time.

Nafyn then works through the list in the background, item by item: the track is resolved to a MusicBrainz recording (by ISRC first, then by searching title + artist + length) and requested like any other. Each item ends as `requested`, `owned`, `already-requested`, `not-found`, `unreleased` or `error`; follow it with `GET /api/v1/import/{id}`. If MusicBrainz is unavailable the item is retried and finally reported as `error`, never as `not-found`. Finished imports are deleted after 30 days. (Importing a single audio file you already own is a different feature: the *Import music* page.)

## Listening insights and the Highlight Reel

"Your Music Year" is opt-in (Settings → Privacy & Security). The insights page shows one period at a time, picked from a **month / year selector**: the months of the year being browsed (never one that has not started) and the year itself. The current year stays hidden until **December 1st**; from **November 1st** it shows a countdown to that day in place of the numbers (web, iOS and Android alike, on the viewer's own calendar). Past years are always open. On December 1st the year is frozen into a snapshot, and the Replay Mix and the Highlight Reel are built from it.

The **Highlight Reel** comes in two forms. The in-app story player is available at once. The **video** is an opt-in render (`POST /api/v1/insights/reel/{year}`, optional `?locale=en|fr`, otherwise the `Accept-Language` header) done by the server, one at a time, in the background: a 9:16 (1080 × 1920, 30 fps) MP4 in the style of Apple Music Replay. Each card is a flat colour at the top falling to black, with the headline in large type and the picture below it; between cards, a stack of picture bands rushes through with motion blur. The cards are: your year (minutes, minutes a day, streak), top artist, top album, top song, top artist of each month (when there are at least three months), and a summary. The colour of a card is its picture's dominant colour, darkened until the white text on it holds a 7:1 contrast ratio. Excerpts of your own top tracks play underneath, crossfaded from card to card (a card whose track is no longer in your library is silent). The text is in **English or French** (`server/utils/reel/copy.ts`). `bun run reel:preview` renders the whole reel from made-up data, no database needed (`--video` for the MP4, `--locale fr`, `--cjk`, `--long`, `--minimal`), and prints any element that leaves the safe area.

In a Docker image, text is drawn with Instrument Serif (bundled) plus whatever fonts the image has for the secondary text and for Japanese/Korean/Chinese names: the Dockerfile installs `font-dejavu` and `font-noto-cjk` for that.

## Video toolkit

[`server/utils/video/`](server/utils/video/README.md) is a small, general library for making videos from code, used by the Highlight Reel and meant to be used again (by people and by AI coding agents) for any other video: moving text and pictures with easing and keyframes, motion blur, loading pictures from disk or from a checked online source, cropping / fitting pictures into boxes, text layout that wraps, shrinks and cuts to fit, bound detection with a safe-area guard so nothing is clipped, audio excerpts from files mixed with fades, and an ffmpeg encoder fed frame by frame. It needs no database and no Nitro auto-imports, so it runs under `bun test` and from scripts. See its [README](server/utils/video/README.md).

## Personalized recommendations

Two systems, built for Nafyn and running inside it — no extra service, no GPU, no external recommender. Everything mathematical is in [`server/utils/recommender/`](server/utils/recommender/) (pure TypeScript, no Nitro imports, so it runs under `bun test` and in the demo scripts); the Nafyn side (data, jobs, API) is `server/core/rec*.ts`.

### Mixes ("Made For You")

Each user's listening is clustered into **listening modes**, and every mode becomes a mix of up to 40 tracks: songs they have (familiar) and songs from the public catalogue they don't (suggestions, playable as a 30-second preview and requestable with one click). Mixes are rebuilt daily, or sooner after enough new listening, and keep their identity across refreshes.

1. **Signals** ([`recData.ts`](server/core/recData.ts)): library entries (saves), playlist adds and playlist titles, the recently-played shelf, and plays — only while that user's listening history is on. Early skips count against a track; everything decays with a half-life.
2. **Audio analysis** ([`mixes/audio.ts`](server/utils/recommender/mixes/audio.ts)): Nafyn measures its own descriptors from the audio (decoded by the bundled ffmpeg): tempo (onset autocorrelation), key and mode (Krumhansl chroma profiles), loudness, brightness, MFCC timbre, danceability and energy; valence and acousticness are labelled estimates. Every library file is analysed once in the background; a suggestion is analysed from its iTunes preview.
3. **Listening modes** ([`mixes/modes.ts`](server/utils/recommender/mixes/modes.ts)): each liked track is a vector of weighted blocks — audio, collaborative-filtering factors (implicit ALS), co-occurrence embedding (PPMI + randomized SVD over playlists and sessions), text (TF-IDF over genres, playlist titles, lyrics), decade, time of day it is played. Weighted spherical k-means++, the number of mixes chosen by weighted silhouette (as many as the listening genuinely separates into, up to `NAFYN_REC_MAX_MIXES`). Each mode is named by its most distinctive facet — genre, mood, decade or time of day — and clients write the title in their own language.
4. **Candidates** ([`recCatalog.ts`](server/core/recCatalog.ts), [`mixes/candidates.ts`](server/utils/recommender/mixes/candidates.ts)): collaborative filtering (ListenBrainz' session-based similar recordings, plus the artists Nafyn users with similar taste hold — only when at least two of them do), audio similarity to the mode, text similarity, and a personalized PageRank over an artist graph. Sources are rank-normalized and fused; hard gates keep a "1990s Mix" in the 1990s. Nothing unreleased, owned or already requested is suggested, and **no user's tracks are ever shown to another user** — suggestions come from the public catalogue only.
5. **Sequencing** ([`mixes/sequencer.ts`](server/utils/recommender/mixes/sequencer.ts)): the familiar/new balance (`NAFYN_REC_FAMILIAR_RATIO`), at most two suggestions in a row, artists spread out, then an order minimizing audio jumps, Camelot-wheel key clashes and tempo clashes along an energy arc (greedy construction + 2-opt).

Every track carries why it is there (`familiar`: how much it was played; `novel`: which evidence weighed most, and through which of your artists it was found).

### Discover (contextual bandit)

The Discover page ([`recBandit.ts`](server/core/recBandit.ts), [`bandit/`](server/utils/recommender/bandit/)) ranks **shelves** (mixes, suggestions, jump back in, rediscover, playlists), then the **cards** inside each shelf, as a contextual multi-armed bandit:

- **Context** *s*: the user's collaborative-filtering embedding (cold start is a flag, not a zero vector), the audio of their last plays, local time of day and weekday, device class, a coarse region from the UTC offset, session signals (plays and skips in the last 30 minutes), library size, and the card's position.
- **Action** *a*: an (item, explanation) pair — explanations ("Because you listen to X", "New release", "Not played in a while", ...) are only offered when a **validity function** says they are true, and the bandit chooses item and explanation jointly.
- **Score**: `Score(s, a) = r̂(s, a) + λ · σ(s, a)`. Policies: **LinUCB** (closed-form ridge regression over crossed context × action features, σ = √(xᵀA⁻¹x), A⁻¹ kept by Sherman–Morrison and re-factorized by Cholesky), **Neural Thompson Sampling** (an MLP or factorization machine, σ from the network gradient, λ ~ N(0, ν²) per arm) and **NeuralUCB**. A full page (5 shelves, ~30 candidates each, every slot re-scored) takes about 3 ms with LinUCB.
- **Reward**: a listen past 30 seconds is a success, an early skip a failure (the earlier, the surer); a suggestion's preview or request counts too; a card nobody touched within 30 minutes is a failure. Longer listening raises the sample's confidence (weight).
- **Propensities**: the served order is randomized (ε-greedy with a decaying ε, softmax, or Thompson sampling with Monte Carlo propensities), and every decision is logged with its context, all candidates, the order shown, the conditional propensity of every position and, once the window closes, the reward (`rec_decisions`).

**Safe policy updates** ([`recOffline.ts`](server/core/recOffline.ts), [`offline/`](server/utils/recommender/offline/)): once a day a candidate model is trained on the older 70 % of the logged traffic and evaluated on the newest 30 % — **IPS**, clipped IPS, **SNIPS**, the direct method and **doubly robust** (with a cross-fitted factorization-machine reward model). It replaces the serving model only if the paired DR estimate of its improvement is, at 95 % confidence, not below `-NAFYN_REC_GATE_MAX_REGRESSION`. Changing `NAFYN_REC_POLICY` goes through the same gate. Reports: `GET /api/v1/recommendations/models` (ADMIN).

### Trying it without data

```bash
bun run rec:mixes [--user N]     # a synthetic world (catalogue with audio, users with known modes, 4 months of history): the mixes built for one user, and how many suggestions truly fit
bun run rec:simulate [--pages N] # online simulation of the Discover page: LinUCB, Neural TS, NeuralUCB vs random and greedy - engagement, regret against the oracle, latency
bun run rec:evaluate             # offline evaluation where the truth is known: IPS / SNIPS / DM / DR of several candidate policies on logged traffic vs their true value, and the gate's verdict
```

`bun run test` includes `tests/recommender/`: the scoring formula, LinUCB's closed form, gradients of the neural models, the propensities (served frequencies match the logged ones), IPS unbiasedness, DR's double robustness (unbiased with a wrong reward model, and with wrong propensities), the end-to-end mixes pipeline and the logged-slate evaluation.

API: `GET /api/v1/recommendations/home` (`?device=&tz=`), `POST /api/v1/recommendations/feedback`, `GET /api/v1/recommendations/mixes`, `GET /api/v1/recommendations/mixes/{id}`, `POST /api/v1/recommendations/mixes/refresh`, `GET|PATCH /api/v1/recommendations/settings`, `GET /api/v1/recommendations/models` (ADMIN). Run the scheduler (`NAFYN_REC_SCHEDULER`) on one replica only.

## Notifications

Nafyn tells people when a request is created, accepted, denied, completed or failed, and when an album they follow comes out. Who is told: the requester and everyone with `MANAGE_REQUESTS`, minus whoever caused the event; a completed request pushes to the requester only, and an auto-accepted request sends managers no "new request".

**Webhooks**: Discord, Slack, ntfy, Gotify or generic JSON, detected from the URL. Anyone can add personal webhooks under **Settings → Notifications**; holders of `MANAGE_WEBHOOKS` add instance-wide ones under **Settings → Webhooks**. A webhook that fails 10 times in a row is disabled and shows its last error.

- Any account can make the server call a URL, so webhooks must be `https` on the default port and must resolve to a public address. The address is checked when saved and resolved again at send time, and the connection goes to that checked address. `NAFYN_WEBHOOK_ALLOW_PRIVATE=true` lifts the restriction for instance webhooks only (a local ntfy, Home Assistant, ...).
- The URL is a credential: listings show only the scheme and host, and the data export only the host.

**Apple push** (the [Nafyn iOS app](https://github.com/lumaa-dev/NafynApp)): alerts, a Live Activity following a download, a release countdown Live Activity, and Now Playing remote sessions. Create an APNs auth key (`.p8`) in your Apple Developer account, put it in `APN_KEY_DIR`, and set `APN_KEY_ID`, `APN_TEAM_ID` and `APN_BUNDLE_ID`; without them APNs stays off silently. `bun run apn:test <deviceToken>` sends a real test push and prints Apple's answer. Devices are listed (one entry per login) and removable under **Settings → Notifications**.

**Android push** (the Nafyn Android app): the same alerts, a Live Update following a download, a release countdown Live Update, and the Now Playing notification of another device. In the Firebase project the Android app is built with, generate a service-account key (Project settings → Service accounts → Generate new private key), store it on the server outside the repository, and set `FCM_SERVICE_ACCOUNT_FILE` to its path; without it FCM stays off silently. `bun run fcm:test <fcmToken>` (or `--user <username>`) sends a real test push and prints Google's answer.

**Upcoming releases**: an album or track that is not released yet cannot be requested. It shows a countdown and a *Notify me* toggle; the notification is sent at local midnight of the release day in the subscriber's own timezone, with a countdown Live Activity three hours before.

## Passkeys

Sign in with a fingerprint, face unlock or security key instead of typing a password. Standard WebAuthn, via `@simplewebauthn`.

**For users**

- Add one under **Settings → Privacy & Security → Passkeys**, give it a label (`iPhone`, `work laptop`, ...), and the **Sign in with a passkey** button on the login page starts working.
- Several per account is fine — one per device is the point. Each row shows when it was added and last used, and can be removed on its own.
- Your password still works. A passkey is an additional way in, not a replacement, so losing a device doesn't lock you out.
- The iPhone and Android apps use the same passkeys: they open the instance's own passkey page in a browser sheet, because a native app passkey only works for one fixed domain and Nafyn runs on any. Nothing to configure.
- Passkeys need a **secure context**: HTTPS, or `localhost`. Over plain `http://` on a LAN IP, browsers hide the whole WebAuthn API and the buttons tell you so rather than failing silently.

**For developers**

- No env var to set: `rpID`/`origin` are derived per request from the hostname ([`server/utils/webauthn.ts`](server/utils/webauthn.ts)), because a self-hosted app can live on any domain. They must stay in lockstep — WebAuthn verification rejects a mismatch.
- Credentials are rows in `passkeys` ([`server/core/passkeys.ts`](server/core/passkeys.ts)); the stored public key is not a secret, unlike an API token.
- Challenges live in memory for a few minutes ([`server/utils/passkeyChallenges.ts`](server/utils/passkeyChallenges.ts)) — two maps, since registration is keyed by an already-authenticated user while login is anonymous until the credential comes back. Losing them on a restart is harmless.
- Routes: `POST /api/v1/auth/passkey/login-options` + `/login` (anonymous), and `/api/v1/user/passkeys/*` (register-options, register, list, delete). A passkey login mints the same session row and JWT as a password login.

## Two-factor codes and passwords

**For users**

- Turn two-factor codes on under **Settings → Privacy & Security**: scan the QR code with any authenticator app (TOTP, 6 digits, 30 seconds), then type one code to confirm. Logging in with your password then asks for a code. A passkey never does, and Subsonic apps then need an [API token](#subsonic-api) instead of the password.
- Forgot your password? The login page offers what your account can do: answer a prompt on the session you used last (web, iPhone or Android), type a two-factor code, or either of the two. With neither, nobody can prove the account is yours.
- Anyone holding a device you are still signed in on can choose a new password from it. Sign lost devices out under **Settings → Privacy & Security**.

**For operators**

- The secrets are encrypted with a key derived from `JWT_SECRET`, so a stolen database alone cannot make codes. **Changing `JWT_SECRET` makes them unreadable**: those accounts can no longer log in with a password until you remove their setup.
- Someone who lost their authenticator, with no passkey and no session left, needs you to do the same. Check that it really is them, then: `DELETE FROM user_totp WHERE userId = '<account id>';`

## Privacy & GDPR

Nafyn is self-hosted, so **you** are the data controller — Nafyn's job is to make the GDPR obligations implementable, and this section is the part you have to act on.

**Set up**

1. Fill in `NAFYN_PRIVACY_CONTROLLER` and `NAFYN_PRIVACY_CONTACT`. The privacy notice at `/privacy` ships with Nafyn, but only you know who runs the instance and how to be reached — with both empty, the page tells visitors plainly that nobody was named, which is not a good look for a notice.
2. Read [`content/en/privacy.md`](content/en/privacy.md) and amend it if your deployment processes anything Nafyn itself doesn't: extra analytics, a reverse proxy that logs requests, off-site backups, an account-provisioning process that collects an email address. The notice is markdown, one file per locale (`content/<code>/privacy.md`, English + French shipped, English used as fallback), parsed at build time — **edits need a rebuild**. Don't put your name in it; that comes from the env vars above so it stays correct without one. The page reads it through `GET /api/v1/privacy` rather than querying `@nuxt/content` in the browser, because the app's CSP blocks the WASM SQLite that a client-side Content query needs.
3. Leave `NAFYN_RETENTION_SCHEDULER` alone unless you run replicas. The retention sweeps are what keeps data from piling up forever.

**What users can do themselves**, all under **Settings → Privacy & Security**:

- **Download everything held about them** (art. 15 + 20) — one JSON file: profile, settings, logins including the IP addresses they came from, library, playlists, requests, recently played, all listening data. Never any secret. `GET /api/v1/user/export`.
- **Delete their account** (art. 17) — permanent, password re-auth required, no administrator involved. `DELETE /api/v1/user/me`.
- **Turn listening history on/off** (art. 7(3)) — off by default, opt-in only, and turning it off stops recording immediately.
- **Turn personalized recommendations off** (art. 21) — on by default; turning it off deletes their mixes, the log of what the Discover page showed them, and stops their library counting towards anyone's recommendations.
- **Delete their listening history** on its own, without deleting the account.
- Read the notice, and manage passkeys and sessions.

**Retention**: sessions (with their IP + user agent) go when they expire after 7 days, or a minute after being revoked. The recently-played shelf is pruned after 180 days. Raw play events are pruned after 3 years — the statistics built from them are not, so no screen changes at that boundary. What the Discover page showed each user (the bandit's decision log) is pruned after 90 days. All of these are tunable, see [Settings](#settings).

**What leaves your server**: MusicBrainz, AcoustID (an audio fingerprint), Cover Art Archive, TheAudioDB and Wikidata (an artist's MBID or name, for its bio and picture), ListenBrainz (an artist MBID, for its listener count), your own slskd instance, and for recommendations ListenBrainz (one recording or artist MBID per request) and the iTunes catalogue (the 30-second preview of a suggestion, to measure its audio). For animated album covers, artwork.boidu.dev (a title, artist, album and duration) and the iTunes catalogue (an album id); the videos themselves are played by the browser or app directly from Apple, which therefore sees its IP address — nothing is loaded with "reduce motion" on. These carry what is being searched for, downloaded or compared — never a username, account id or listening history. The exceptions are ListenBrainz scrobbling and [Discord Rich Presence](#discord-rich-presence), which a user turns on by connecting their own account: what they play is then sent to that account.

**One accepted weak point, worth knowing before you deploy**: Subsonic API tokens are stored in readable form, because the Subsonic protocol's token challenge requires a secret the server can re-hash. Account passwords are bcrypt-hashed as normal. This is disclosed in the notice rather than hidden, but it means your database dump contains working app passwords — treat it accordingly.

**For developers**: account deletion is `eraseAccount()` in [`server/core/accountErasure.ts`](server/core/accountErasure.ts) and nothing else may delete an account. No table has a foreign key to `users`, so nothing cascades and that function names every table by hand. **Adding a table with a `userId` column means adding it there** — no constraint will remind you. Export is [`server/core/accountExport.ts`](server/core/accountExport.ts).

## Nafyn Unity

Unity lets the devices on your account control each other's playback. One device plays the music (the **master**); any other device logged into the same account (a browser or a third-party app) becomes a **slave** and can change the track, queue, volume, seek position, and see the lyrics in sync.

**For users**

- It is on by default. Turn it off account-wide in **Settings → Privacy & Security**, or only for the current browser session with the "this device" option there.
- The first device to press play becomes the master. Any device can press **Play here** to take control.
- If the master drops off, other devices are told straight away and it has 30 seconds to reconnect before playback is released.
- **Settings → Privacy & Security** also lists every login on your account. Revoke any device there to sign it out immediately.

**For developers**

- Server: [`server/routes/ws/unity.ts`](server/routes/ws/unity.ts) (WebSocket at `/ws/unity?token=`) and [`server/utils/unityRegistry.ts`](server/utils/unityRegistry.ts). The server only relays commands and tracks who is master. It never runs playback itself.
- Client: [`app/composables/useUnity.ts`](app/composables/useUnity.ts) is a drop-in replacement for `usePlayer()`. On a slave, mutators send commands instead of changing local audio.
- Sessions: each login is a row in `sessions`, and its id is the JWT `jti` claim. Revocation is checked through a short in-memory cache in [`server/utils/sessionCache.ts`](server/utils/sessionCache.ts).
- Single instance only. The live registry is in memory, so run with `NAFYN_UNITY_ENABLED=false` if you run more than one replica behind a load balancer.
- `NAFYN_UNITY_SCHEDULER=false` stops the session-cleanup job on a given replica.

## Discord Rich Presence

Users can connect their Discord account under **Settings → Profile**, on the web or in the apps. The song they are playing then shows on it as "Listening to …", and disappears when they pause or stop.

**For users**

- [Listening history](#listening-insights-and-the-highlight-reel) must be on to connect, and nothing is shown while it is off.
- The status can say the track's title, the album's title, the artist's name, or "Nafyn". The other details stay on the activity's card.
- There is only ever one presence, whatever the number of devices: it follows the [Nafyn Unity](#nafyn-unity) master. So Unity has to be on, and songs played from Subsonic apps are not shown.
- Covers you uploaded yourself are not shown: Discord can only load public pictures.

**Setting it up**

1. Create an application on the [Discord developer portal](https://discord.com/developers/applications). Its name and icon are what users see when they authorize it.
2. Under **OAuth2**, add `<NAFYN_PUBLIC_URL>/discord` as a redirect, e.g. `https://music.example.com/discord`. It has to match letter for letter.
3. Under **Discord Social SDK → Getting Started**, fill in the form. Until then Discord refuses the authorization with `invalid_scope`.
4. Put the client ID and client secret of the OAuth2 page in `DISCORD_CLIENT_ID` and `DISCORD_CLIENT_SECRET`, set `NAFYN_PUBLIC_URL`, and restart Nafyn.

**Before you turn it on**: Nafyn updates the presence from the server through Discord's *headless sessions*, so it works on a phone and without the Discord app open. Discord does not document them; Nafyn follows the [community documentation](https://docs.discord.food/resources/presence#create-headless-session). They can change or stop working at any time, and Discord may consider this use of the Social SDK outside its developer terms, which is a risk for your Discord application. The only permission Discord offers for this (`sdk.social_layer_presence`) also covers a user's friends list, and the authorization screen says so; Nafyn never reads it.

**For developers**: [`server/core/discordPresence.ts`](server/core/discordPresence.ts) holds the accounts and decides what is shown, [`server/utils/discordApi.ts`](server/utils/discordApi.ts) is the Discord client. Tokens are stored encrypted. Like Unity, it works on a single instance only.

## Subsonic API

Nafyn exposes a [Subsonic API](http://www.subsonic.org/pages/api.jsp)-compatible endpoint at `/rest`, so any Subsonic client (Navidrome's own apps, [Sound Room](https://apps.apple.com/app/sound-room) on iOS, DSub, Substreamer, Arpeggi, ...) can browse and stream a Nafyn library directly — point the app at your bare Nafyn server URL (the client appends `/rest/...` itself). Each user's Subsonic connection details are shown in-app under **Settings → Subsonic**.

Covers authentication, ID3-mode browsing (artists/albums/songs), search, playlists, cover art, streaming, and scrobbling. Not covered: folder/index browsing (non-ID3 clients), podcasts, radio, jukebox, shares, bookmarks, chat, starring/ratings, transcoding.

Both password-based login (`p=`) and token-based login (`t=`/`s=`) work, but not with the same secret. Nafyn stores account passwords as one-way bcrypt hashes, which a token challenge can never be verified against — so `t=`/`s=` only works against an **API token** (Settings → Subsonic → API tokens), a separate revocable app password each user generates themselves. An API token also works as a plain `p=` password. The real account password only ever works with `p=`. See [`server/utils/subsonicAuth.ts`](server/utils/subsonicAuth.ts) and [`server/core/apiTokens.ts`](server/core/apiTokens.ts) for details, and [`server/routes/rest/[method].ts`](server/routes/rest/%5Bmethod%5D.ts) for the endpoint implementations.

## Nafyn API

Everything the web app does goes through a versioned JSON API under `/api/v1` (authenticated with the JWT returned by `POST /api/v1/auth/login`, sent as a bearer token). List endpoints are paginated with `?page=&limit=` and answer `{ items, page, limit, total, hasMore }`; download progress is streamed over the `/ws/downloads` WebSocket.

An OpenAPI 3.1 description is generated from the routes: `bun run openapi` writes it to `openapi/nafyn.openapi.json` (`--out <file>`, `--server <url>`). It is served live, with a Scalar docs UI, in development, and in production only when `NAFYN_PUBLIC_OPENAPI=true`.

Clients built on it: 
- [Safyn](https://github.com/lumaa-dev/Safyn) - Swift package, which wraps every endpoint, and the [Nafyn iOS app](https://github.com/lumaa-dev/NafynApp).

## Tech stack

- [Nuxt 4](https://nuxt.com/) (Vue 3) — frontend + server API routes (Nitro)
- `mysql2` — database
- `musicbrainz-api` — TypeScript types for MusicBrainz payloads only; all requests go through Nafyn's own rate-limited [`MusicBrainzRepository`](server/utils/musicbrainzRepository.ts)
- TheAudioDB — artist bios and pictures (free key by default, `THEAUDIODB_API_KEY`), with Wikidata / Wikimedia Commons as the fallback picture
- Discord — Rich Presence (OAuth2 and headless sessions, each user's own authorization)
- ListenBrainz — scrobbling (each user's own token, no instance key) and artist listener counts
- `slskd` (external, self-hosted) — Soulseek network access
- `fpcalc` + AcoustID — audio fingerprint verification (fingerprint and duration always regenerated from the file, candidates scored — see [How it works](#how-it-works))
- `music-metadata` — tag reading/writing
- `fluent-ffmpeg` / `ffmpeg-static` — audio processing and the encoder of the video toolkit
- `@napi-rs/canvas` — the 2D canvas (Skia) the video toolkit draws frames with, fonts included
- `jsonwebtoken` + `bcrypt` — auth
- `@parse/node-apn` — Apple push notifications
- `@simplewebauthn/server` + `/browser` — passkey registration and login
- `@nuxt/content` — the privacy notice, as markdown under `content/`
- `@nuxtjs/i18n` — English + French locales
- ListenBrainz Labs — similar recordings / artists for the recommender (no key); the recommender's numerics (linear algebra, ALS, SVD, the bandits, the neural models and their gradients, DSP) are hand-written TypeScript, no ML dependency

## Development

```bash
bun run dev       # dev server, --host
bun run build     # production build
bun run generate  # static generation
bun run preview   # preview production build
bun run test      # tests, no network needed
bun run check:env # configuration report (exits 1 on errors)
bun run openapi   # write the OpenAPI spec to openapi/nafyn.openapi.json (--out <file>, --server <url>)
bun run reel:preview  # render the highlight reel from made-up data (see Listening insights)
bun run rec:mixes / rec:simulate / rec:evaluate   # recommender demos on synthetic data, see Personalized recommendations
```

Tests (`bun run test`) need no network. Lint with `bunx eslint .` (the config is generated: run `nuxt prepare` first if it is missing). The server layout and the conventions behind it are written down in [`CLAUDE.md`](CLAUDE.md); page route prefixes in [`app/pages/README.md`](app/pages/README.md).

Nafyn's look and behaviour follow a set of design guidelines, [`DESIGN.md`](DESIGN.md), which apply to the web app and to the [iOS app](https://github.com/lumaa-dev/NafynApp) alike. It is written and edited by hand by the maintainer: read it before changing anything users see or touch, follow it over what the code currently does.

Built on Nuxt 4.4.8. See [Nuxt docs](https://nuxt.com/docs/getting-started/introduction) for framework details.

## License

Nafyn is released under the [GNU Affero General Public License v3.0](LICENSE). If you run a modified version as a network service, you must offer its source to the people using it.
