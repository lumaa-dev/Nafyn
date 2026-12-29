---
title: Privacy notice
description: What this Nafyn instance stores about you, why, and for how long.
updated: 2026-12-29
---

Nafyn is self-hosted software: this notice describes what the software stores and why. The person or
organisation running this particular instance decides everything else, and is who you contact about your
data.

<!--
  Operator notes (not rendered - HTML comments are stripped from the output):

  * You are the data controller. You may amend this notice, and you should if your deployment does anything
    Nafyn itself does not - extra analytics, a reverse proxy that logs requests, off-site backups, an
    account-provisioning process that collects an email address, and so on.
  * Do NOT add your name or contact details here. The page renders those above this document from
    NAFYN_PRIVACY_CONTROLLER / NAFYN_PRIVACY_CONTACT, so they stay correct without a rebuild.
  * This file is parsed at build time. Edits need a rebuild (bun run build) to appear in production.
  * Retention periods below must match the code: raw play events use insights.rawEventRetentionDays
    (default 1095 days), the recently-played shelf uses retention.recentlyPlayedDays (default 180 days),
    sessions expire after 7 days. If you retune those app_settings, retune this too.
-->

## What is stored

All of it stays on this instance's own server and database. Nothing below is sold, shared with advertisers,
or used to profile you across other services.

### Your account

Username, optional display name, optional avatar image, your permissions, and the ListenBrainz / Discogs
usernames you choose to link. Needed to have an account at all.

*Kept until you delete your account.*

### Your public profile

Your profile page (`/u/<username>`) is **public**: anyone with the link, signed in or not, sees your display
name, your avatar, the ListenBrainz / Discogs usernames you linked, how many tracks your library holds, and the
playlists you own that are set to public. Link previews (Discord, social networks) show the same. Your
private playlists, your track list and your listening history are never part of it.

*Visible as long as the account exists. Set a playlist to private to take it off the page.*

### Your credentials

Your password as a bcrypt hash (never the password itself), any passkeys you register, and any API tokens
you generate for Subsonic apps. If you turn on two-factor codes, the secret your authenticator app shares with
Nafyn, encrypted, and when you turned them on. If you connect a Discord account, its id and username, and the tokens
Discord gives Nafyn for it, encrypted.

If you ask for a new password from the login page, that request and the kind of device it came from ("Safari on
iPhone") are shown on the session you used last, so you can answer it there. It is only held in memory.

*Kept until you remove them, or until you delete your account. A password request is gone after 10 minutes.*

### Logins

One record per login, holding the IP address and browser user agent it came from and when it was last used, so
you can see your active sessions, sign a lost device out, and be asked for a new password on the right one.

*Deleted when the session expires (7 days) or shortly after you revoke it.*

### Your library

Which tracks you have access to, and when they were added. Audio files themselves are shared between users
of this instance, not duplicated per person.

*Kept until you remove the track, or delete your account.*

### Pinned items

The albums, playlists and tracks you pinned, and when. Only you see them.

*Kept until you unpin them, or delete your account.*

### Playlists

Playlists you create, who is a member of them, and who added each track.

*Your own playlists are deleted with your account; tracks you added to someone else's playlist stay, with
your name removed.*

### Download requests

What was requested, when, and its outcome - the instance's record of what it downloaded.

*Kept as an operational record, with your account removed from it when you delete your account.*

### Playlist imports

When you import a playlist from another service (from the Nafyn app), the tracks in it - title, artist, album,
length and ISRC code - and what became of each one: requested, already in your library, or not found.

*Deleted 30 days after the import finishes, and with your account.*

### Recently played

The last few tracks, albums and playlists you started playback from, to fill the "recently played" shelf.

*Automatically deleted after 6 months.*

### Listening history

Off unless you turn it on. When on: what you played, when, and for how long - this is what powers your
insights, Replay Mixes and year-end summary.

*Individual plays are deleted after 3 years; the statistics built from them are kept until you delete your
history or your account. Turning the setting off stops new recording immediately.*

### Personalized recommendations

On unless you turn it off (Settings -> Privacy & Security). Nafyn builds mixes and the Discover page from what
you have in your library, what you added to playlists, the recently-played shelf and - only while listening
history is on - your plays. Stored for that:

- **Your mixes**: the listening modes found in your music (a genre, a decade, a mood, a time of day), the
  tracks of each, and the suggested recordings with the reason each was chosen.
- **A summary of your taste**: a short list of numbers computed from your library and plays, and the artists
  you listen to most, used to rank what the Discover page shows.
- **What the Discover page showed you**, each time you open it: what was shown, in which order, the context it
  was ranked in (time of day, your device type, your coarse region from your time zone), the probability of
  each choice, and what you did with it within 30 minutes (opened it, played it and for how long, played its
  preview, requested it). This is how the page learns what works, and how a new ranking method is checked on
  past visits before it is used for anyone.

Your library also counts, as an anonymous aggregate, towards other people's recommendations: an artist several
people with similar taste listen to can be suggested to them. No track you own is ever shown to anyone else,
and suggestions only come from the public music catalogue.

*Mixes are rebuilt every day. What the Discover page showed you is deleted after 90 days. Turning the setting
off deletes all of it at once and stops your library counting for anyone.*

### Preferences

Display, playback and Nafyn Unity settings, plus your listening-history and recommendations choices.

*Kept until you delete your account.*

### Notifications

Only what you set up yourself:

- **Webhooks** you add: their name, address and which events they receive. A webhook address works like a
  password for the channel it posts to, so it is never shown back to you in full or included in your export.
- **Apple device tokens**, registered by the Nafyn app on iPhone or iPad so it can show notifications, Live
  Activities and Now Playing controls. Each token is tied to the login that registered it.
- **Followed releases**: which upcoming albums and tracks you asked to be notified about, and your timezone,
  so the notification arrives at midnight your time.

*Device tokens are deleted when you sign out of that device or revoke its session, and after 6 months
without use. Followed releases are deleted 30 days after they come out. Webhooks are kept until you remove
them or delete your account.*

## What leaves the server

Nafyn queries outside services to find and identify music. These calls carry what is being searched for or
downloaded - never your username, your account id, or your listening history.

- The instance's own slskd / Soulseek instance, to search for and download files. Your Nafyn account is not
  disclosed to it; the slskd credentials belong to the operator.
- **MusicBrainz**, to resolve recordings, releases and artists.
- **AcoustID**, which receives an audio fingerprint of a downloaded file to confirm it is the right
  recording.
- **TheAudioDB** and **Wikidata / Wikimedia Commons**, for artist biographies and pictures. They receive an
  artist's identifier or name, never who asked.
- **Apple's iTunes catalogue**, which receives the title and artist of a track you don't own when you play
  its 30-second preview, or when that preview is analysed (its tempo, key, energy...) to decide whether it
  fits one of your mixes.
- **ListenBrainz** (MetaBrainz Foundation), to find recordings and artists similar to the ones in your mixes,
  and to show how many listeners an artist has. It receives one recording or artist identifier at a time,
  never who asked or why.
- **Discogs**, when you import your Discogs collection: Nafyn reads that collection by the Discogs username
  you give it.
- **Cover Art Archive**, to fetch artwork.
- **artwork.boidu.dev** and **Apple's iTunes catalogue**, to find animated album covers. They receive a track's
  title, artist, album and length, never who asked. The animated covers themselves are played **directly from
  Apple's servers by your browser or app**, which therefore see your IP address and which cover is shown. Turning on
  "reduce motion" on your device keeps covers still, and nothing is then loaded from Apple for them.

A text search you type is sent to MusicBrainz and, when you request something, to the Soulseek network as the
search term. If that matters to you, note that
search terms are the one thing here you control directly.

**ListenBrainz scrobbling is the other exception**, and only if you connect your ListenBrainz account yourself
(Settings -> Profile): every track you play (title, artist, album, length, its MusicBrainz identifiers and
when you played it) is then sent to *your* ListenBrainz account, under the MetaBrainz Foundation's own privacy
policy. ListenBrainz listens are public on your ListenBrainz profile. Nafyn keeps the user token you give it
(never your MusicBrainz password) until you disconnect it or delete your Nafyn account.

**Discord Rich Presence is another one**, and only if you connect your Discord account yourself (Settings ->
Profile) with your listening history on: the title, artist, album and cover of the track you are playing, and when
it started, are sent to Discord while it plays, and shown to whoever can see your Discord status. Discord's own
privacy policy applies to them. Nothing is sent once you pause, turn your listening history off, disconnect Discord or
delete your Nafyn account; disconnecting also withdraws the authorization you gave Nafyn on Discord. That
authorization covers more than Nafyn uses, your friends list included, which Nafyn never reads.

**Notifications are the exception** to "never your username", because telling someone about a request is
their whole point:

- **Webhooks** (Discord, Slack, ntfy, Gotify or another service of the webhook owner's choosing) receive the
  title, artist and cover of the media concerned, and the display name of whoever requested it. Your own
  webhooks only receive notifications meant for you. Webhooks set up by the operator for the whole instance
  receive every download request - including your name when you make one.
- **Apple Push Notification service** relays push notifications to Apple devices you registered through the
  Nafyn app; Apple acts as a processor for that delivery. If you manage requests, your devices are told about
  other people's requests, including their display names.

## Your rights

Under the GDPR you can, at any time and without giving a reason:

- **See everything held about you** (art. 15).
- **Get it as a machine-readable file** you can take elsewhere (art. 20).
- **Correct anything inaccurate** (art. 16).
- **Have your account and its data permanently deleted** (art. 17).
- **Withdraw consent for listening history**, which stops recording immediately (art. 7(3)).
- **Object to or restrict processing** (art. 18, 21).

Access, portability, listening-history consent and account deletion are all self-service, under
**Settings → Privacy & Security**.

If the operator of this instance will not act on a request, you can complain to your national data
protection authority.

## Security

Passwords are stored as bcrypt hashes, two-factor secrets are encrypted. Sessions are signed tokens that can be
revoked individually; someone holding a device you are still signed in on can choose a new password from it, so sign
lost devices out. Whether this instance is reachable over HTTPS, who can see its database, and how it is backed up are all down to
its operator - ask them if you need to know.

One exception worth knowing: API tokens for Subsonic apps are stored in readable form, because the Subsonic
protocol's authentication requires it. Treat one like a password and revoke it if a device is lost.
