FROM balena/open-balena-base:24.0.0-no-init@sha256:130f3d8e42b52d619da857ae5ffd5ce81a69168664fdd9d408ed7caa095703d5

WORKDIR /usr/src/app

ENV NODE_ENV=production

COPY docker-hc ./
RUN chmod +x docker-hc

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && \
    npm cache clean --force

COPY src/ src/

CMD [ "npm", "start" ]
