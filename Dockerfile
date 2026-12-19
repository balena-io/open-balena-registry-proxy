FROM balena/open-balena-base:23.0.3-no-init@sha256:0249690d8cc16f781ed0ba31d7ad45c8a3811702348a423765fd522d8a7d2029

WORKDIR /usr/src/app

ENV NODE_ENV=production

COPY docker-hc ./
RUN chmod +x docker-hc

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && \
    npm cache clean --force

COPY src/ src/

CMD [ "npm", "start" ]
