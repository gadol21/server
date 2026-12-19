FROM node:25-alpine AS source

# Pinned commit on gadol21/mirotalk `dev` branch (low-latency music-lesson audio defaults).
ARG MIROTALK_REF=bb4ce42bb780899d96c859769a9005f7a537a17c

ADD https://github.com/gadol21/mirotalk/archive/${MIROTALK_REF}.tar.gz /tmp/mirotalk.tar.gz

RUN mkdir -p /src \
    && tar -xzf /tmp/mirotalk.tar.gz --strip-components=1 -C /src

FROM node:25-alpine

WORKDIR /src

ENV NODE_ENV="production"

COPY --from=source /src/package*.json ./

RUN npm ci --omit=dev --silent \
    && npm cache clean --force \
    && rm -rf /tmp/* /var/tmp/*

COPY --from=source --chown=node:node /src/app ./app
COPY --from=source --chown=node:node /src/public ./public

# Use an empty .env instead of upstream .env.template so demo defaults (public Metered
# TURN relay, RNNoise custom noise suppression, DTX, post-call survey) are never loaded.
RUN cp ./app/src/config.template.js ./app/src/config.js \
    && : > ./.env \
    && chown node:node ./app/src/config.js ./.env

USER node

EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:3000/buttons').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "app/src/server.js"]
