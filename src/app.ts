import express from 'express';
import * as proxy from 'http-proxy-middleware';
import jsonwebtoken from 'jsonwebtoken';
import { ERROR_DENIED } from './errors.ts';
import { TRUST_PROXY, REGISTRY_URL } from './config.ts';

/*
 * Upper bound for the Authorization header length. Registry tokens with one
 * access entry are about 1 KiB, and each extra scope adds about 200 bytes.
 */
export const MAX_AUTHORIZATION_LENGTH = 8192;

/*
 * Matches a single Bearer credential in compact JWS form: three base64url
 * segments separated by '.'.
 */
const BEARER_JWS_REGEX =
	/^Bearer ([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;

/**
 * Returns the JWS from a `Bearer <jws>` Authorization header value, or
 * undefined if the value is not exactly in that form.
 */
export function parseBearerToken(header: string): string | undefined {
	if (header.length > MAX_AUTHORIZATION_LENGTH) {
		return;
	}
	return BEARER_JWS_REGEX.exec(header)?.[1];
}

/*
 * Group 1: version
 * Optional:
 * - Group 2: repository name
 * - Group 3: request method
 * - Group 4: tag
 */
const URL_REGEX = /^\/([\w\d]*)\/(?:([\s\S]+)\/(manifests|blobs)\/([\s\S]+))?$/;

// https://github.com/opencontainers/distribution-spec/blob/main/spec.md#pulling-manifests
const REPOSITORY_NAME_REGEX =
	/^[a-z0-9]+(?:(?:\.|_|__|-+)[a-z0-9]+)*(?:\/[a-z0-9]+(?:(?:\.|_|__|-+)[a-z0-9]+)*)*$/;
const REPOSITORY_NAME_MAX_LENGTH = 255;

// https://github.com/opencontainers/image-spec/blob/main/descriptor.md#digests
const DIGEST_REGEX = /^[a-z0-9]+(?:[+._-][a-z0-9]+)*:[a-zA-Z0-9=_-]+$/;
const DIGEST_MAX_LENGTH = 1024;

function rewriteRepository(
	req: express.Request,
	res: express.Response,
	next: express.NextFunction,
) {
	// validate the path only, the query string is forwarded unchanged
	const queryStart = req.originalUrl.indexOf('?');
	const pathname =
		queryStart === -1 ? req.originalUrl : req.originalUrl.slice(0, queryStart);
	const query = queryStart === -1 ? '' : req.originalUrl.slice(queryStart);

	const matches = pathname.match(URL_REGEX);

	if (matches == null) {
		// the url could not be parsed
		res.status(403).json(ERROR_DENIED);
		return;
	}

	if (matches[2] == null || matches[4] == null) {
		// just a version request, forward it
		next();
		return;
	}

	const version = matches[1];
	const repository = matches[2];
	const method = matches[3];
	const tag = matches[4];

	if (!req.headers['authorization']) {
		// we need the authorization header with a JWT to go any further
		next();
		return;
	}

	const token = parseBearerToken(req.headers['authorization']);

	if (token == null) {
		// bail out if the auth header is not in the expected bearer format
		res.status(403).json(ERROR_DENIED);
		return;
	}

	// https://docs.docker.com/registry/spec/auth/jwt/
	const jwt = jsonwebtoken.decode(token);

	if (
		typeof jwt !== 'object' ||
		jwt === null ||
		!Object.hasOwn(jwt, 'access') ||
		!Array.isArray(jwt.access)
	) {
		// bail out if the provided jwt contents are invalid
		res.status(403).json(ERROR_DENIED);
		return;
	}

	// API should have added an 'alias' field to the access list of the JWT
	const access = jwt.access.find(
		(a) => a.type === 'repository' && a.alias === repository,
	);

	/**
	 * The expected interface is as follows, but we enforce typescript verifying all as it's potentially untrusted
	 * interface Access {
	 * 	name: string;
	 * 	type: string;
	 * 	actions: string[];
	 * 	alias?: string;
	 * }
	 */

	if (access?.name == null || typeof access.name !== 'string') {
		// bail out if we could not match this request to an alias in the JWT
		res.status(403).json(ERROR_DENIED);
		return;
	}

	// the JWT is not verified here, so only forward values that match the registry grammar
	if (
		access.name.length > REPOSITORY_NAME_MAX_LENGTH ||
		!REPOSITORY_NAME_REGEX.test(access.name) ||
		(method === 'blobs' &&
			(tag.length > DIGEST_MAX_LENGTH || !DIGEST_REGEX.test(tag)))
	) {
		res.status(403).json(ERROR_DENIED);
		return;
	}

	// rewrite the request and replace the alias with the real repo path
	res.locals.path =
		[
			'',
			version,
			access.name,
			method,
			method === 'manifests' ? 'latest' : tag,
		].join('/') + query;

	next();
}

function registryProxyMiddleware(target: string) {
	return proxy.createProxyMiddleware({
		logger: console,
		target,
		changeOrigin: true,
		on: {
			proxyReq(proxyReq, req: express.Request, res: express.Response) {
				// this runs outside the express error handling, so a throw here would crash the process
				try {
					if (res.locals.path) {
						console.debug(`<== ${proxyReq.path}`);
						proxyReq.path = res.locals.path;
						console.debug(`==> ${proxyReq.path}`);
					} else {
						proxyReq.path = req.originalUrl;
					}
				} catch (err) {
					// abort the upstream request and let the proxy error handler respond
					proxyReq.destroy(err as Error);
				}
			},
		},
	});
}

function registryProxy(
	target: string = REGISTRY_URL,
	trustProxy: string | number | boolean = TRUST_PROXY,
) {
	// create express server
	const app = express();
	app.set('trust proxy', trustProxy);

	// proxy endpoint
	app.use('/v2', rewriteRepository, registryProxyMiddleware(target));

	app.use((_req, res, next) => {
		res.set('X-Frame-Options', 'DENY');
		res.set('X-Content-Type-Options', 'nosniff');
		next();
	});

	// ping endpoint
	app.use('/ping', (_req, res) => {
		res.status(200).send('pong');
	});

	// return express server
	return app;
}

export default registryProxy;
