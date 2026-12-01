FROM balena/open-balena-base:22.2.4-no-init@sha256:dca423ad2c3511187613289b97df5d2569e867e0a8163002f165b26702a351f2

WORKDIR /usr/src/app

ENV NODE_ENV=production

COPY docker-hc ./
RUN chmod +x docker-hc

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && \
    npm cache clean --force

COPY src/ src/

CMD [ "npm", "start" ]
