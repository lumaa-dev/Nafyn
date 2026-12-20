# Nafyn Pages
- `a` is for albums
- `ar` is for artists
- `l` is for library content (albums/tracks) - `l/a` and `l/t` are library-scoped album/track views (owned tracks only, Play/Shuffle instead of Request)
- `t` is for track content
- `privacy` is the privacy notice (GDPR art. 13). One of the few pages reachable while logged out, alongside `login` and `register` - it has to be readable before an account exists
- `insights` is for personal listening insights - `insights` is the weekly/monthly/yearly hub, `insights/{year}` is the year-end package (reel + share cards + full ranked lists), and `insights/replay/{year}` is the Replay Mix (`current` and `all-time` are accepted in place of a year)
- `l/import` is the manual import of an audio file the user already owns (not the playlist import, which is API-only)
- `now-playing`, `search`, `requests`, `library` and `settings` are single pages; `login` and `register` are full-viewport and bypass the header margin
- `discover` is the Discover page: shelves of mixes, suggestions, albums and playlists, ranked by the recommender's contextual bandit (server/core/recBandit.ts), under the featured track's banner and the Featured Tracks / Your Music Year shortcuts (shown whether personalization is on or not); `featured` is the read-only Featured Tracks playlist (server/core/featured.ts); `mix/{id}` is one personalized mix (familiar tracks play, suggestions are previewed and requested)
