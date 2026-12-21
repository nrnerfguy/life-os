# Life OS on a website host. The database and photos stay on a mounted volume at /data.
FROM node:24-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    LIFE_PHOTO_DIR=/data/photos \
    TRUST_PROXY=1

EXPOSE 3000
CMD ["node", "server/index.js"]
