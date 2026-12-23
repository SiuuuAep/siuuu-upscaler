# Video AI 5 · Lite — container image for Google Cloud Run (or any container host).
#
# This image serves the web app and its on-device Lite engine only. It does NOT
# contain Topaz Video AI, its ffmpeg build, model weights or any other Topaz
# binaries, so /api/status reports the local Topaz engine as unavailable and
# previews/exports run entirely in the visitor's browser.
FROM node:22-alpine

WORKDIR /app

# Only the web app + zero-dependency server are copied (see .dockerignore).
COPY package.json server.mjs index.html sw.js manifest.webmanifest ./
COPY css ./css
COPY js ./js
COPY icons ./icons

ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0

EXPOSE 8080
USER node

CMD ["node", "server.mjs"]
