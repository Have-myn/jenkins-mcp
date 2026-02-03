FROM node:24.11.1 AS build

WORKDIR /app

COPY package.json package-lock.json ./

RUN npm ci

COPY . .

RUN node ./node_modules/typescript/bin/tsc

FROM node:24.11.1 AS runtime

WORKDIR /app

RUN apt-get update && \
    apt-get install -y --no-install-recommends \
      curl \
      wget \
      iproute2 \
      net-tools \
      procps \
      ca-certificates \
      inetutils-telnet \
      netcat-traditional && \
    rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production

COPY package.json package-lock.json ./

RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /app/dist ./dist
COPY --from=build /app/public ./public

EXPOSE 3000

ENV PORT=3000

CMD ["node", "dist/web/server.js"]
