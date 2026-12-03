# Dockerfile
FROM node:22-alpine AS build
WORKDIR /app

# package-lock.json too, so the build installs the versions the project was tested with
COPY package.json package-lock.json* ./
RUN npm install -g npm@latest && npm install

COPY . .
# the commit this image is built from (no .git in the build context); shown at the bottom of Settings
ARG NUXT_BUILD_SHA=""
ENV NUXT_BUILD_SHA=${NUXT_BUILD_SHA}
RUN npm run build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000
# Node runs file reads, DNS lookups, bcrypt and image work on 4 threads by default; with music streaming, downloads and
# logins at once they queue behind each other. 16 keeps them apart.
ENV UV_THREADPOOL_SIZE=16

# chromaprint provides fpcalc, needed by server/utils/fingerprint.ts to verify downloads against AcoustID;
# font-dejavu / font-noto-cjk: the highlight reel video draws names in any script (the bundled Instrument Serif is Latin only);
# ca-certificates is required for outbound HTTPS (AcoustID/MusicBrainz/TheAudioDB/ListenBrainz) to trust valid certs
RUN apk add --no-cache chromaprint ca-certificates font-dejavu font-noto-cjk

COPY --from=build /app/.output ./.output

# the server doesn't need root. It writes under /app/.data (temp files, cover cache) and /app/music; when those
# are bind-mounted, the host directories have to be writable by uid 1000 (the `node` user).
RUN mkdir -p /app/.data /app/music && chown -R node:node /app
USER node

EXPOSE 3000

# the root redirects (302) to the library; any answer at all means the server is up
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -q --spider http://127.0.0.1:${PORT:-3000}/ || exit 1

CMD ["node", ".output/server/index.mjs"]