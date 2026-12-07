import 'dotenv/config';
import { expect } from 'chai';
import request from 'supertest';
import app from '../../src/app.ts';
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
