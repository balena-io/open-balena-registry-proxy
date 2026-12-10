import 'dotenv/config';
import { expect } from 'chai';
import request from 'supertest';
import app, { MAX_AUTHORIZATION_LENGTH } from '../../src/app.ts';
import { ERROR_DENIED } from '../../src/errors.ts';
import registry from '../test-lib/registry.ts';
import access from '../fixtures/access.json' with { type: 'json' };
import { generateToken } from '../test-lib/token.ts';
import type http from 'http';

let mockRegistry: http.Server;
const mockRegistryPort = 5000;

const REGISTRY_URL = `http://127.0.0.1:${mockRegistryPort}`;

before(function (done) {
	mockRegistry = registry.listen(mockRegistryPort, () => {
		console.log(`Mock registry started on port ${mockRegistryPort}`);
		done();
	});
});

after(function (done) {
	mockRegistry.close(done);
});

describe('GET /ping', function () {
	it('responds with Ok', async function () {
		await request(app(REGISTRY_URL))
			.get('/ping')
			.send()
			.expect(200)
			.expect('pong');
	});
});

// https://docs.docker.com/registry/spec/api/#api-version-check
describe('GET /v2/', function () {
	it('responds with unauthorized', async function () {
		const response = await request(app(REGISTRY_URL)).get('/v2/');
		expect(response.status).equals(401);
		expect(response.headers['www-authenticate']).to.exist;
	});
});

describe('get manifest with jwt name outside the repository name grammar', function () {
	const alias = 'balenablocks/dashboard/0.1.1';
	const invalidNames = [
		'v2/2ee28d5283d76785fec6e8fb67155a88 x',
		'v2/2ee28d5283d76785fec6e8fb67155a88\r\nX-Injected: 1',
		'v2/2ee28d5283d76785fec6e8fb67155a88Ā',
		'v2/2ee28d5283d76785fec6e8fb67155a88?x=1',
		'v2/2ee28d5283d76785fec6e8fb67155a88#x',
		'v2/../2ee28d5283d76785fec6e8fb67155a88',
		'/v2/2ee28d5283d76785fec6e8fb67155a88',
		'V2/2ee28d5283d76785fec6e8fb67155a88',
		'',
	];
	for (const name of invalidNames) {
		it(`should respond with 403 for name ${JSON.stringify(name)}`, async function () {
			const jwt = generateToken([
				{ type: 'repository', name, alias, actions: ['pull'] },
			]);
			await request(app(REGISTRY_URL))
				.get(`/v2/${alias}/manifests/latest`)
				.set('Authorization', `Bearer ${jwt}`)
				.send()
				.expect(403);
		});
	}
});

describe('get blob with digest outside the digest grammar', function () {
	const alias = 'balenablocks/dashboard/0.1.1';
	const invalidDigests = [
		'sha256:d3ad%20c0de',
		'sha256:d3ad/c0de',
		'SHA256:d3adc0de',
		'd3adc0de',
	];
	for (const digest of invalidDigests) {
		it(`should respond with 403 for digest ${JSON.stringify(digest)}`, async function () {
			const jwt = generateToken([
				{
					type: 'repository',
					name: 'v2/2ee28d5283d76785fec6e8fb67155a88',
					alias,
					actions: ['pull'],
				},
			]);
			await request(app(REGISTRY_URL))
				.get(`/v2/${alias}/blobs/${digest}`)
				.set('Authorization', `Bearer ${jwt}`)
				.send()
				.expect(403);
		});
	}
});

// the proxy is a pull path, so blob uploads through an alias are denied
describe('blob upload through an alias', function () {
	const alias = 'balenablocks/dashboard/0.1.1';
	const uploads = [
		{ method: 'post', path: 'blobs/uploads/' },
		{
			method: 'patch',
			path: 'blobs/uploads/3f5a1c9e-7b2d-4e8a-9c6f-1d2e3f4a5b6c',
		},
		{
			method: 'put',
			path: 'blobs/uploads/3f5a1c9e-7b2d-4e8a-9c6f-1d2e3f4a5b6c',
		},
	] as const;
	for (const { method, path } of uploads) {
		it(`should respond with 403 for ${method.toUpperCase()} ${path}`, async function () {
			const jwt = generateToken([
				{
					type: 'repository',
					name: 'v2/2ee28d5283d76785fec6e8fb67155a88',
					alias,
					actions: ['pull', 'push'],
				},
			]);
			await request(app(REGISTRY_URL))
				[method](`/v2/${alias}/${path}`)
				.set('Authorization', `Bearer ${jwt}`)
				.send()
				.expect(403);
		});
	}
});

describe('get blob with a query string', function () {
	it('should validate the digest without the query and forward the query', async function () {
		const alias = 'balenablocks/dashboard/0.1.1';
		const name = 'v2/2ee28d5283d76785fec6e8fb67155a88';
		const jwt = generateToken([
			{ type: 'repository', name, alias, actions: ['pull'] },
		]);
		await request(app(REGISTRY_URL))
			.get(`/v2/${alias}/blobs/sha256:d3adc0de?x=1&y=2`)
			.set('Authorization', `Bearer ${jwt}`)
			.send()
			.expect(200)
			.expect('X-Received-Url', `/v2/${name}/blobs/sha256:d3adc0de?x=1&y=2`);
	});
});

// https://docs.docker.com/registry/spec/api/#pulling-an-image
access.forEach((item) => {
	describe(`get latest manifest with valid jwt`, function () {
		it('should respond with OK', async function () {
			const jwt = generateToken([item]);
			await request(app(REGISTRY_URL))
				.get(`/v2/${item.alias}/manifests/latest`)
				.set('Authorization', `Bearer ${jwt}`)
				.send()
				.expect(200);
		});
	});

	describe(`get sha256 digest with valid jwt`, function () {
		it('should respond with OK', async function () {
			const jwt = generateToken([item]);
			await request(app(REGISTRY_URL))
				.get(`/v2/${item.alias}/blobs/sha256:d3adc0de`)
				.set('Authorization', `Bearer ${jwt}`)
				.send()
				.expect(200);
		});
	});

	describe(`get latest manifest with invalid jwt (missing alias)`, function () {
		it('should respond with with 403', async function () {
			// @ts-expect-error deleting a required property
			delete item['alias'];
			const jwt = generateToken([item]);
			await request(app(REGISTRY_URL))
				.get(`/v2/${item.alias}/manifests/latest`)
				.set('Authorization', `Bearer ${jwt}`)
				.send()
				.expect(403);
		});
	});

	describe(`get latest manifest with invalid jwt (missing name)`, function () {
		it('should respond with with 403', async function () {
			// @ts-expect-error deleting a required property
			delete item['name'];
			const jwt = generateToken([item]);
			await request(app(REGISTRY_URL))
				.get(`/v2/${item.alias}/manifests/latest`)
				.set('Authorization', `Bearer ${jwt}`)
				.send()
				.expect(403);
		});
	});

	describe(`get latest manifest with invalid jwt (missing actions)`, function () {
		it('should respond with with 403', async function () {
			// @ts-expect-error deleting a required property
			delete item['actions'];
			const jwt = generateToken([item]);
			await request(app(REGISTRY_URL))
				.get(`/v2/${item.alias}/manifests/latest`)
				.set('Authorization', `Bearer ${jwt}`)
				.send()
				.expect(403);
		});
	});

	describe(`get invalid path (missing tag) with valid jwt`, function () {
		it('should respond with with 403', async function () {
			const jwt = generateToken([item]);
			await request(app(REGISTRY_URL))
				.get(`/v2/${item.alias}/manifests`)
				.set('Authorization', `Bearer ${jwt}`)
				.send()
				.expect(403);
		});
	});

	describe(`get invalid path (missing method) with valid jwt`, function () {
		it('should respond with with 403', async function () {
			const jwt = generateToken([item]);
			await request(app(REGISTRY_URL))
				.get(`/v2/${item.alias}`)
				.set('Authorization', `Bearer ${jwt}`)
				.send()
				.expect(403);
		});
	});

	describe(`get invalid path (missing version) with valid jwt`, function () {
		it('should respond with with 404', async function () {
			const jwt = generateToken([item]);
			await request(app(REGISTRY_URL))
				.get(`/${item.alias}/manifests`)
				.set('Authorization', `Bearer ${jwt}`)
				.send()
				.expect(404);
		});
	});
});

describe('Authorization header validation', function () {
	const path = '/v2/balenablocks/dashboard/0.1.1/manifests/latest';
	const validAccess = {
		type: 'repository',
		name: 'v2/2ee28d5283d76785fec6e8fb67155a88',
		alias: 'balenablocks/dashboard/0.1.1',
		actions: ['pull'],
	};

	const rejected: Array<[string, () => string]> = [
		['a non-Bearer scheme', () => 'Basic dXNlcjpwYXNz'],
		[
			'a lowercase bearer scheme',
			() => `bearer ${generateToken([validAccess])}`,
		],
		['a token that is not a JWS', () => 'Bearer not-a-jws'],
		[
			'extra content after the token',
			() => `Bearer ${generateToken([validAccess])} extra`,
		],
		[
			'two credentials',
			() => `Bearer ${generateToken([validAccess])}, Bearer a.b.c`,
		],
		['garbage base64 segments', () => 'Bearer aaaa.bbbb.cccc'],
		[
			'a non-JSON payload with typ JWT',
			() => {
				const header = Buffer.from('{"alg":"HS256","typ":"JWT"}').toString(
					'base64url',
				);
				const payload = Buffer.from('{not json').toString('base64url');
				return `Bearer ${header}.${payload}.c2ln`;
			},
		],
		// @ts-expect-error null is not a valid access entry
		['a null access entry', () => `Bearer ${generateToken([null])}`],
		// @ts-expect-error a string is not a valid access entry
		['a primitive access entry', () => `Bearer ${generateToken(['x'])}`],
		[
			'a non-string name',
			() =>
				`Bearer ${generateToken([{ ...validAccess, name: 1 as unknown as string }])}`,
		],
		[
			'a token over the length limit',
			() => {
				const jwt = generateToken([validAccess]);
				return `Bearer ${jwt}${'a'.repeat(MAX_AUTHORIZATION_LENGTH)}`;
			},
		],
	];

	for (const [description, header] of rejected) {
		it(`responds with 403 for ${description}`, async function () {
			const response = await request(app(REGISTRY_URL))
				.get(path)
				.set('Authorization', header());
			expect(response.status).equals(403);
			expect(response.body).deep.equals(ERROR_DENIED);
		});
	}

	// Repository names that are not valid in a request path.
	const invalidNames = [
		'a b',
		'line\r\nbreak',
		'\u0000',
		'Ā',
		'../../x?y#z',
		'UPPER/case',
		'a'.repeat(256),
	];

	for (const name of invalidNames) {
		it(`responds with 403 for repository name ${JSON.stringify(name.slice(0, 30))}`, async function () {
			const jwt = generateToken([{ ...validAccess, name }]);
			const response = await request(app(REGISTRY_URL))
				.get(path)
				.set('Authorization', `Bearer ${jwt}`);
			expect(response.status).equals(403);
			expect(response.body).deep.equals(ERROR_DENIED);
		});
	}

	it('skips access entries that are not repository aliases', async function () {
		const jwt = generateToken([
			// @ts-expect-error null is not a valid access entry
			null,
			{ ...validAccess, type: 'registry', name: 'v2/registry-scope' },
			{ ...validAccess, alias: undefined },
			validAccess,
		]);
		await request(app(REGISTRY_URL))
			.get(path)
			.set('Authorization', `Bearer ${jwt}`)
			.expect(200)
			.expect('X-Received-Url', `/v2/${validAccess.name}/manifests/latest`);
	});

	it('responds with 403 when the first entry for an alias has an invalid name', async function () {
		const jwt = generateToken([{ ...validAccess, name: 'UPPER' }, validAccess]);
		const response = await request(app(REGISTRY_URL))
			.get(path)
			.set('Authorization', `Bearer ${jwt}`);
		expect(response.status).equals(403);
		expect(response.body).deep.equals(ERROR_DENIED);
	});

	it('skips an entry with a non-string name for the same alias', async function () {
		const jwt = generateToken([
			{ ...validAccess, name: 1 as unknown as string },
			validAccess,
		]);
		await request(app(REGISTRY_URL))
			.get(path)
			.set('Authorization', `Bearer ${jwt}`)
			.expect(200)
			.expect('X-Received-Url', `/v2/${validAccess.name}/manifests/latest`);
	});

	// Long malformed headers that stay under the length limit.
	const malformedHeaders: Array<[string, (n: number) => string]> = [
		['a run of "/"', (n) => `Bearer ${'/'.repeat(n)},`],
		['one long segment', (n) => `Bearer ${'a'.repeat(n)}.`],
		['a long last segment', (n) => `Bearer a.b.${'a'.repeat(n)}!`],
		['many dots', (n) => `Bearer ${'a.'.repeat(n / 2)}!`],
	];

	for (const [description, build] of malformedHeaders) {
		it(`responds with 403 for ${description} under the length limit`, async function () {
			const response = await request(app(REGISTRY_URL))
				.get(path)
				.set('Authorization', build(8000));
			expect(response.status).equals(403);
			expect(response.body).deep.equals(ERROR_DENIED);
		});
	}

	it('responds with 403 for a malformed header over the length limit', async function () {
		const response = await request(app(REGISTRY_URL))
			.get(path)
			.set('Authorization', `Bearer ${'/'.repeat(15000)},`);
		expect(response.status).equals(403);
	});
});
