FROM balena/open-balena-base:23.0.2-no-init@sha256:9c13d83d92e828738129281b5a4f514b015a0b6a0226ef0bfe229a520ad1e4f0

WORKDIR /usr/src/app

ENV NODE_ENV=production

COPY docker-hc ./
RUN chmod +x docker-hc

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && \
    npm cache clean --force

COPY src/ src/

CMD [ "npm", "start" ]
