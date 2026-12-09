FROM balena/open-balena-base:23.0.1-no-init@sha256:2c7a94dd260d834a3efdc54353f77a6234515985afabccee5fcd75aeeb802482

WORKDIR /usr/src/app

ENV NODE_ENV=production

COPY docker-hc ./
RUN chmod +x docker-hc

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && \
    npm cache clean --force

COPY src/ src/

CMD [ "npm", "start" ]
