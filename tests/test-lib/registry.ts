import express from 'express';
import * as authorization from 'auth-header';
import jsonwebtoken from 'jsonwebtoken';
import { ERROR_DENIED } from '../../src/errors.ts';
import fixture from '../fixtures/access.json' with { type: 'json' };

// copy so that specs that mutate the shared fixture do not change the registry
// the JSON module is cached, so specs and this registry share the same objects,
// and some specs delete their properties before later specs expect a 200
const access = structuredClone(fixture);

// listen on /v2 for version, manifest, and blobs requests
// if JWT is not included, return 401 with www-authentication header
// if JWT is included verify that name in the url matches the scope name and return OK

/*
 * Group 1: version
 * Optional:
 * - Group 2: repository name
 * - Group 3: request method
 * - Group 4: tag
 */
const URL_REGEX = /^\/([\w\d]*)\/(?:([\s\S]+)\/(manifests|blobs)\/([\s\S]+))?$/;

// create express server
const app = express();

app.use('/v2/', (req, res) => {
	function needsAuth() {
		const realm = 'http://127.0.0.1/auth/v1/token';
		const service = req.headers.host!;
		res.set(
			'WWW-Authenticate',
			authorization.format('Bearer', undefined, { realm, service }),
		);
		res.status(401).send();
	}

	if (!req.headers['authorization']) {
		needsAuth();
		return;
	}

	const auth = authorization.parse(req.headers['authorization']);

	if (auth.params.error || !auth.token || auth.scheme !== 'Bearer') {
		// bail out if the auth header is not in the expected bearer format
		return res.status(403).json(ERROR_DENIED);
	}

	// https://docs.docker.com/registry/spec/auth/jwt/
	const jwt = jsonwebtoken.decode(auth.token as string);

	if (jwt == null) {
		throw new Error('Invalid JWT');
	}

	const matches = req.originalUrl.match(URL_REGEX);

	if (matches == null || matches.length < 4) {
		// the url could not be parsed
		return res.status(403).json(ERROR_DENIED);
	}

	const found = access.find(
		(a) => a.type === 'repository' && a.name === matches[2],
	);

	if (found != null) {
		// expose the received url so tests can check the proxy rewrite
		res.set('X-Received-Url', req.originalUrl);
		return res.status(200).send();
	}

	return res.status(403).json(ERROR_DENIED);
});

export default app;
