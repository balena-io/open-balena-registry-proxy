FROM balena/open-balena-base:23.0.4-no-init@sha256:88841bc5f4882a692fe3934f64981147de092e5de029f731cdebbae95164b47f

WORKDIR /usr/src/app

ENV NODE_ENV=production

COPY docker-hc ./
RUN chmod +x docker-hc

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts && \
    npm cache clean --force

COPY src/ src/

CMD [ "npm", "start" ]
