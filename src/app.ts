import express from 'express';
import * as proxy from 'http-proxy-middleware';
import jsonwebtoken from 'jsonwebtoken';
import { z } from 'zod';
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

// https://github.com/opencontainers/distribution-spec/blob/main/spec.md#pulling-manifests
const REPOSITORY_NAME_REGEX =
	/^[a-z0-9]+(?:(?:\.|_|__|-+)[a-z0-9]+)*(?:\/[a-z0-9]+(?:(?:\.|_|__|-+)[a-z0-9]+)*)*$/;
const REPOSITORY_NAME_MAX_LENGTH = 255;

function isValidRepositoryName(name: string): boolean {
	return (
		name.length <= REPOSITORY_NAME_MAX_LENGTH &&
		REPOSITORY_NAME_REGEX.test(name)
	);
}

// https://distribution.github.io/distribution/spec/auth/jwt/
// API should have added an 'alias' field to the access list of the JWT.
// An entry that is not a repository with a string name and a string alias
// becomes undefined, so one unrelated entry does not invalidate the whole
// token. An invalid name becomes undefined but keeps its entry, so the first
// entry for an alias decides the result and a later entry cannot replace it.
const RepositoryAccess = z
	.object({
		type: z.literal('repository'),
		name: z
			.string()
			.transform((name) => (isValidRepositoryName(name) ? name : undefined)),
		alias: z.string(),
	})
	// .catch replaces any failed entry, null included, with undefined;
	// .optional only lets undefined type-check as the catch value
	.optional()
	.catch(undefined);

// z.object also reads inherited properties, so require 'access' to be own.
// The refine runs on the raw input: z.object outputs a new object, where
// 'access' is always own.
const TokenClaims = z
	.unknown()
	.refine(
		(jwt) =>
			typeof jwt === 'object' && jwt !== null && Object.hasOwn(jwt, 'access'),
	)
	.pipe(z.object({ access: z.array(RepositoryAccess) }));

/**
 * Returns the real repository name for an alias from the JWT access list,
 * or undefined if the token is malformed or has no matching entry.
 * The token is not verified here: the upstream registry verifies it.
 */
function resolveAlias(token: string, alias: string): string | undefined {
	const claims = TokenClaims.safeParse(jsonwebtoken.decode(token));
	return claims.data?.access.find((a) => a?.alias === alias)?.name;
}

/*
 * Group 1: version
 * Optional:
 * - Group 2: repository name
 * - Group 3: request method
 * - Group 4: tag
 */
const URL_REGEX = /^\/([\w\d]*)\/(?:([\s\S]+)\/(manifests|blobs)\/([\s\S]+))?$/;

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

	let name: string | undefined;
	try {
		name = resolveAlias(token, repository);
	} catch {
		// malformed token contents must give 403, not 500
	}

	if (name == null) {
		// bail out if we could not match this request to an alias in the JWT
		res.status(403).json(ERROR_DENIED);
		return;
	}

	// the JWT is not verified here, so only forward digests that match the registry grammar
	// resolveAlias already checks the repository name
	if (
		method === 'blobs' &&
		(tag.length > DIGEST_MAX_LENGTH || !DIGEST_REGEX.test(tag))
	) {
		res.status(403).json(ERROR_DENIED);
		return;
	}

	// rewrite the request and replace the alias with the real repo path
	res.locals.path =
		['', version, name, method, method === 'manifests' ? 'latest' : tag].join(
			'/',
		) + query;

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
