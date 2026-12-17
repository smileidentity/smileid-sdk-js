import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  APIError,
  AuthenticationError,
  ConnectionError,
  UnexpectedResponseError,
  ValidationError,
} from '../errors/index.js';
import { Consent } from '../helpers/consent.js';
import { resolveConfig } from './config.js';
import { SmileID } from './client.js';
import { Transport } from './transport.js';
import {
  FAKE_IMAGE,
  FAKE_LIVENESS,
  jsonResponse,
  recordingFetch,
  routerFetch,
  type RecordedRequest,
} from '../testing/mock.js';

const consent = Consent.granted({
  grantedAt: '2026-03-06T12:00:00.000Z',
  noticeLanguage: 'EN',
  noticePrivacyPolicyUrl: 'https://example.com/privacy',
});
const userDetails = { givenNames: 'John', lastName: 'Doe', email: 'john@example.com' };
const accepted = (): Response =>
  jsonResponse(202, { status: 'Accepted', job_id: 'job_1', user_id: 'user_1' });
const jobStatus = (): Response =>
  jsonResponse(200, { status: 'processing', job_id: 'job_1', user_id: 'user_1' });
const jobId = 'job_01h8x9y2z3a4b5c6d7e8f9g0h1';

const isToken = (r: RecordedRequest): boolean => r.url.endsWith('/v3/token');

/** Scalar form fields of a multipart body, by name. */
function fields(req: RecordedRequest): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of req.bodyText.matchAll(/name="([^"]+)"\r\n\r\n([^\r]*)\r\n/g)) {
    out[m[1]] = m[2];
  }
  return out;
}

function enhancedKyc(client: SmileID, userId?: string): Promise<unknown> {
  return client.enhancedKyc.verify({
    country: 'NG',
    idType: 'NIN',
    idNumber: '12345678901',
    userDetails,
    consent,
    userId,
  });
}

test('sends lowercase headers to /v3/token and no request body when no claims are set', async () => {
  const { fetch, requests } = routerFetch(() =>
    jsonResponse(200, { last_known_status: 'online' }),
  );
  const client = new SmileID({ partnerId: '1234', apiKey: 'apikey', fetch });
  await client.services.idStatus({ country: 'NG', idType: 'NIN' });
  const req = requests.find(isToken);
  assert.ok(req, 'a token request was made');
  assert.equal(req.method, 'POST');
  assert.equal(req.headers['smileid-partner-id'], '1234');
  assert.equal(req.headers['smileid-api-key'], 'apikey');
  assert.equal(req.headers['SmileID-Token'], undefined, 'token call is unauthenticated');
  assert.equal(req.bodyText, '', 'no body sent to the token endpoint');
});

const kycId = { country: 'NG', idType: 'NIN', idNumber: '12345678901' };
const selfie = { selfieImage: FAKE_IMAGE, livenessImages: FAKE_LIVENESS };
const docImages = { ...selfie, document: FAKE_IMAGE, country: 'NG' };
const person = { userDetails, consent };

const jobOperations: Record<string, (c: SmileID) => Promise<unknown>> = {
  enhanced_kyc: (c) => c.enhancedKyc.verify({ ...kycId, ...person, userId: 'user-1' }),
  document_verification: (c) =>
    c.documents.verify({ ...docImages, ...person, userId: 'user-1' }),
  enhanced_document_verification: (c) =>
    c.documents.verifyEnhanced({ ...docImages, idType: 'PASSPORT', ...person, userId: 'user-1' }),
  residency_document_verification: (c) =>
    c.documents.verifyResidency({ ...docImages, visa: FAKE_IMAGE, ...person, userId: 'user-1' }),
  biometric_kyc: (c) =>
    c.biometricKyc.verify({ ...kycId, ...selfie, ...person, userId: 'user-1' }),
  smart_selfie_registration: (c) =>
    c.biometric.enroll({ ...selfie, ...person, userId: 'user-1' }),
  smart_selfie_authentication: (c) =>
    c.biometric.authenticate({ ...selfie, ...person, userId: 'user-1' }),
  smart_selfie_compare: (c) =>
    c.biometric.compare({
      selfieImage: FAKE_IMAGE,
      comparisonImage: FAKE_IMAGE,
      comparisonImageType: 'ID_PHOTO',
      ...person,
      userId: 'user-1',
    }),
};

const nonJobOperations: Record<string, (c: SmileID) => Promise<unknown>> = {
  status: (c) => c.verifications.retrieve(jobId),
  replay: (c) => c.verifications.replay(jobId),
  report_fraud: (c) =>
    c.users.flagFraud('user-1', { reason: 'ACCOUNT_TAKEOVER', reportedBy: 'risk@partner.example' }),
  id_status: (c) => c.services.idStatus({ country: 'NG', idType: 'NIN' }),
  id_number_rate_limit_reset: (c) =>
    c.services.resetIdNumberRateLimit({ country: 'NG', idType: 'BVN', idNumber: '1' }),
};

const anyResponse = (): Response =>
  jsonResponse(200, { status: 'processing', job_id: 'job_1', user_id: 'user_1' });

function enrolledKyc(client: SmileID, options?: { timeout?: number }): Promise<unknown> {
  return client.biometricKyc.verify(
    { ...kycId, ...person, useEnrolledImage: true, userId: 'user-1' },
    options,
  );
}

for (const [product, call] of Object.entries(jobOperations)) {
  test(`${product}: the token binds the job user and product`, async () => {
    const { fetch, requests } = routerFetch(anyResponse);
    await call(new SmileID({ partnerId: '1234', apiKey: 'k', fetch }));
    const req = requests.find(isToken);
    assert.ok(req);
    assert.match(req.headers['Content-Type'], /^multipart\/form-data; boundary=/);
    assert.deepEqual(fields(req), { user_id: 'user-1', product });
  });
}

test('enhancedKyc.verifySync: the token binds the job user and the enhanced_kyc product', async () => {
  const { fetch, requests } = routerFetch(anyResponse);
  const client = new SmileID({ partnerId: '1234', apiKey: 'k', fetch });
  await client.enhancedKyc.verifySync({ ...kycId, ...person, userId: 'user-1' });
  const req = requests.find(isToken);
  assert.ok(req);
  assert.deepEqual(fields(req), { user_id: 'user-1', product: 'enhanced_kyc' });
});

// Basic KYC takes no user id, so its token binds only the product.
const basicKycOperations: Record<string, (c: SmileID) => Promise<unknown>> = {
  'basicKyc.verify': (c) => c.basicKyc.verify({ ...kycId, ...person }),
  'basicKyc.verifySync': (c) => c.basicKyc.verifySync({ ...kycId, ...person }),
};

for (const [name, call] of Object.entries(basicKycOperations)) {
  test(`${name}: the token binds the basic_kyc product and no user`, async () => {
    const { fetch, requests } = routerFetch(anyResponse);
    await call(new SmileID({ partnerId: '1234', apiKey: 'k', fetch }));
    const req = requests.find(isToken);
    assert.ok(req);
    assert.deepEqual(fields(req), { product: 'basic_kyc' });
  });
}

const amlBody = { countries: ['NG'], userDetails, consent, userId: 'user-1' };
const amlOperations: Record<string, [string, (c: SmileID) => Promise<unknown>]> = {
  'aml.screen': ['one_time_aml', (c) => c.aml.screen({ ...amlBody, fullName: 'John Doe' })],
  'aml.screenSync': [
    'one_time_aml',
    (c) => c.aml.screenSync({ ...amlBody, fullName: 'John Doe', idempotencyKey: 'k'.repeat(16) }),
  ],
  'aml.monitor': ['aml', (c) => c.aml.monitor({ ...amlBody, fullName: 'John Doe' })],
};

for (const [name, [product, call]] of Object.entries(amlOperations)) {
  test(`${name}: the token binds the job user and the ${product} product`, async () => {
    const { fetch, requests } = routerFetch(anyResponse);
    await call(new SmileID({ partnerId: '1234', apiKey: 'k', fetch }));
    const req = requests.find(isToken);
    assert.ok(req);
    assert.deepEqual(fields(req), { user_id: 'user-1', product });
  });
}

test('aml.monitoringNews: the token binds the aml product and no user', async () => {
  const { fetch, requests } = routerFetch(() =>
    jsonResponse(200, { job_id: 'j', product: 'aml_monitoring_news', user_id: 'u', meta: {}, news: [] }),
  );
  const client = new SmileID({ partnerId: '1234', apiKey: 'k', fetch });
  await client.aml.monitoringNews(jobId, 'ref_001', { newsCategory: 'financial_crime' });
  const req = requests.find(isToken);
  assert.ok(req);
  assert.deepEqual(fields(req), { product: 'aml' });
});

const linkIdTypes = [{ country: 'NG', idType: 'NIN', verificationMethod: 'enhanced_kyc' }];
const phoneAddressOperations: Record<string, [string, (c: SmileID) => Promise<unknown>]> = {
  'phone.verify': [
    'phone_number_verification',
    (c) =>
      c.phone.verify({
        country: 'NG',
        phoneNumber: '+2348012345678',
        userDetails,
        consent,
        userId: 'user-1',
      }),
  ],
  'address.verify': [
    'address_verification',
    (c) =>
      c.address.verify({
        address: '12 Test Road',
        country: 'ZA',
        idNumber: '9001015800085',
        userDetails,
        consent,
        userId: 'user-1',
      }),
  ],
};

for (const [name, [product, call]] of Object.entries(phoneAddressOperations)) {
  test(`${name}: the token binds the body user and the ${product} product`, async () => {
    const { fetch, requests } = routerFetch(accepted);
    await call(new SmileID({ partnerId: '1234', apiKey: 'k', fetch }));
    const req = requests.find(isToken);
    assert.ok(req);
    assert.deepEqual(fields(req), { user_id: 'user-1', product });
  });
}

Object.assign(nonJobOperations, {
  'smileLinks.create': (c: SmileID) =>
    c.smileLinks.create({
      idTypes: linkIdTypes,
      name: 'Onboarding',
      noticePrivacyPolicyUrl: 'https://partner.example/privacy',
      isSingleUse: true,
      userId: 'user-1',
    }),
  'smileLinks.list': (c: SmileID) => c.smileLinks.list(),
  'smileLinks.retrieve': (c: SmileID) => c.smileLinks.retrieve('65983864-e8c6-4d09-890a-2e5f88fc50f6'),
  'smileLinks.update': (c: SmileID) =>
    c.smileLinks.update('65983864-e8c6-4d09-890a-2e5f88fc50f6', { isDisabled: true }),
});

for (const [name, call] of Object.entries(nonJobOperations)) {
  test(`${name}: the token binds nothing`, async () => {
    const { fetch, requests, tokenCalls } = routerFetch(anyResponse);
    await call(new SmileID({ partnerId: '1234', apiKey: 'k', fetch }));
    assert.equal(tokenCalls(), 1);
    assert.equal(requests.find(isToken)?.bodyText, '');
  });
}

test('a job without a user binds only its product', async () => {
  const { fetch, requests } = routerFetch(accepted);
  await enhancedKyc(new SmileID({ partnerId: '1234', apiKey: 'k', fetch }));
  const req = requests.find(isToken);
  assert.ok(req);
  assert.deepEqual(fields(req), { product: 'enhanced_kyc' });
});

test('each job sends the token minted for it', async () => {
  const { fetch, requests, tokenCalls } = routerFetch(accepted);
  const client = new SmileID({ partnerId: '1234', apiKey: 'k', fetch });
  await enhancedKyc(client);
  await enhancedKyc(client);
  await enhancedKyc(client);
  assert.equal(tokenCalls(), 3);
  const used = requests.filter((r) => !isToken(r)).map((r) => r.headers['SmileID-Token']);
  assert.deepEqual(used, ['token_1', 'token_2', 'token_3']);
});

test('a 401 is not retried', async () => {
  const { fetch, requests, tokenCalls } = routerFetch(() =>
    jsonResponse(401, { status: 'Unauthorized', message: 'nope' }),
  );
  const client = new SmileID({ partnerId: '1234', apiKey: 'k', fetch });
  await assert.rejects(() => enhancedKyc(client), AuthenticationError);
  assert.equal(requests.filter((r) => !isToken(r)).length, 1);
  assert.equal(tokenCalls(), 1);
});

test('retries of an idempotent request reuse its token', async () => {
  const { fetch, requests } = recordingFetch([
    jsonResponse(200, { token: 'tok_1' }),
    jsonResponse(503, { status: 'error', message: 'busy' }),
    jsonResponse(200, { status: 'processing', job_id: 'job_1' }),
  ]);
  const client = new SmileID({ partnerId: '1234', apiKey: 'k', fetch });
  await client.verifications.retrieve(jobId);
  assert.equal(requests.filter(isToken).length, 1, 'one mint for both attempts');
  const attempts = requests.filter((r) => !isToken(r));
  assert.equal(attempts.length, 2);
  assert.deepEqual(
    attempts.map((r) => r.headers['SmileID-Token']),
    ['tok_1', 'tok_1'],
  );
});

const failedMints: [string, Response, new (...args: never[]) => Error][] = [
  ['401', jsonResponse(401, { status: 'Unauthorized', message: 'bad key' }), AuthenticationError],
  ['503', jsonResponse(503, { status: 'error', message: 'busy' }), APIError],
  ['empty token', jsonResponse(200, { token: '' }), UnexpectedResponseError],
];
for (const [name, response, error] of failedMints) {
  test(`a failed token mint (${name}) never sends the job`, async () => {
    const { fetch, requests } = recordingFetch([response]);
    const client = new SmileID({ partnerId: '1234', apiKey: 'k', fetch, maxRetries: 0 });
    await assert.rejects(() => enhancedKyc(client), error);
    assert.equal(requests.filter((r) => !isToken(r)).length, 0);
  });
}

test('the token request uses the request timeout', async () => {
  const requests: string[] = [];
  const fetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    requests.push(String(input));
    return new Promise((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    });
  };
  const client = new SmileID({ partnerId: '1234', apiKey: 'k', fetch, maxRetries: 0, timeout: 60_000 });
  const started = Date.now();
  await assert.rejects(
    () => client.enhancedKyc.verify({ ...kycId, ...person }, { timeout: 20 }),
    ConnectionError,
  );
  assert.ok(Date.now() - started < 5_000);
  assert.deepEqual(requests.length, 1);
  assert.ok(requests[0].endsWith('/v3/token'));
});

test('the token request honours the request signal', async () => {
  const { fetch, requests } = routerFetch(accepted);
  const client = new SmileID({ partnerId: '1234', apiKey: 'k', fetch });
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    () => client.enhancedKyc.verify({ ...kycId, ...person }, { signal: controller.signal }),
    ConnectionError,
  );
  assert.equal(requests.length, 0);
});

for (const userId of ['', ' user-1', 'user-1 ']) {
  test(`user id ${JSON.stringify(userId)} is rejected before any request`, async () => {
    const { fetch, requests } = routerFetch(accepted);
    const client = new SmileID({ partnerId: '1234', apiKey: 'k', fetch });
    await assert.rejects(() => enhancedKyc(client, userId), ValidationError);
    await assert.rejects(
      () => client.biometric.authenticate({ ...selfie, ...person, userId }),
      /userId/,
    );
    assert.equal(requests.length, 0);
  });
}

test('biometric KYC binds the enrolled-image grant to its token, not the job body', async () => {
  const { fetch, requests } = routerFetch(accepted);
  await enrolledKyc(new SmileID({ partnerId: '1234', apiKey: 'k', fetch }));
  const token = requests.find(isToken);
  const job = requests.find((r) => !isToken(r));
  assert.ok(token && job);
  assert.deepEqual(fields(token), {
    user_id: 'user-1',
    product: 'biometric_kyc',
    use_enrolled_image: 'true',
  });
  assert.doesNotMatch(job.bodyText, /name="(use_enrolled_image|selfie_image|liveness_images)"/);
});

type DocumentCall = (
  c: SmileID,
  extra: { useEnrolledImage?: boolean; userId?: string },
) => Promise<unknown>;

const documentOperations: Record<string, DocumentCall> = {
  document_verification: (c, extra) => c.documents.verify({ ...docImages, ...person, ...extra }),
  enhanced_document_verification: (c, extra) =>
    c.documents.verifyEnhanced({ ...docImages, idType: 'PASSPORT', ...person, ...extra }),
  residency_document_verification: (c, extra) =>
    c.documents.verifyResidency({ ...docImages, visa: FAKE_IMAGE, ...person, ...extra }),
};

for (const [product, call] of Object.entries(documentOperations)) {
  test(`${product}: binds the enrolled-image grant to its token and sends no selfie`, async () => {
    const { fetch, requests } = routerFetch(accepted);
    await call(new SmileID({ partnerId: '1234', apiKey: 'k', fetch }), {
      useEnrolledImage: true,
      userId: 'user-1',
    });
    const token = requests.find(isToken);
    const job = requests.find((r) => !isToken(r));
    assert.ok(token && job);
    assert.deepEqual(fields(token), { user_id: 'user-1', product, use_enrolled_image: 'true' });
    assert.doesNotMatch(job.bodyText, /name="(use_enrolled_image|selfie_image)"/);
    // Liveness images, when given, are still sent: they are checked against the enrolled selfie.
    assert.equal(job.bodyText.match(/name="liveness_images"/g)?.length, 6);
    assert.equal(job.headers['User-ID'], undefined);
    assert.equal(fields(job).user_id, 'user-1');
  });

  test(`${product}: without the grant, the token carries none and the selfie is sent`, async () => {
    const { fetch, requests } = routerFetch(accepted);
    await call(new SmileID({ partnerId: '1234', apiKey: 'k', fetch }), {
      useEnrolledImage: false,
      userId: 'user-1',
    });
    const token = requests.find(isToken);
    const job = requests.find((r) => !isToken(r));
    assert.ok(token && job);
    assert.deepEqual(fields(token), { user_id: 'user-1', product });
    assert.match(job.bodyText, /name="selfie_image"/);
  });

  test(`${product}: the enrolled-image grant needs a userId`, () => {
    const { fetch, requests } = routerFetch(accepted);
    const client = new SmileID({ partnerId: '1234', apiKey: 'k', fetch });
    assert.throws(
      () => call(client, { useEnrolledImage: true }),
      (err: unknown) =>
        err instanceof ValidationError && /userId is required when useEnrolledImage/.test(err.message),
    );
    assert.equal(requests.length, 0);
  });

  test(`${product}: a non-boolean useEnrolledImage is rejected`, () => {
    const { fetch, requests } = routerFetch(accepted);
    const client = new SmileID({ partnerId: '1234', apiKey: 'k', fetch });
    assert.throws(
      () => call(client, { useEnrolledImage: 'true' as unknown as boolean, userId: 'user-1' }),
      /useEnrolledImage must be a boolean/,
    );
    assert.equal(requests.length, 0);
  });
}

test('the grant does not reach later requests', async () => {
  const { fetch, requests, tokenCalls } = routerFetch((req) =>
    req.url.endsWith('/v3/biometric_kyc') ? accepted() : jobStatus(),
  );
  const client = new SmileID({ partnerId: '1234', apiKey: 'k', fetch });
  await enrolledKyc(client);
  await client.verifications.retrieve(jobId);
  assert.equal(tokenCalls(), 2);
  const jobs = requests.filter((r) => !isToken(r));
  assert.equal(jobs[0].headers['SmileID-Token'], 'token_1');
  assert.equal(jobs[1].headers['SmileID-Token'], 'token_2');
  assert.equal(requests.filter(isToken)[1].bodyText, '');
});

test('the transport refuses a grant without a user', async () => {
  const { fetch, requests } = routerFetch(accepted);
  const transport = new Transport(resolveConfig({ partnerId: '1234', apiKey: 'k', fetch }));
  await assert.rejects(
    () =>
      transport.withEnrolledImageGrant().execute({
        method: 'POST',
        path: '/v3/biometric_kyc',
        authenticated: true,
        needsPartnerIdHeader: true,
        idempotent: false,
      }),
    /userId is required/,
  );
  assert.equal(requests.length, 0);
});

const registerArgs = {
  selfieImage: FAKE_IMAGE,
  livenessImages: FAKE_LIVENESS,
  userDetails,
  consent,
};
const compareArgs = {
  selfieImage: FAKE_IMAGE,
  comparisonImage: FAKE_IMAGE,
  comparisonImageType: 'ID_PHOTO' as const,
  userDetails,
  consent,
};
const allowNewEnrollOperations: Record<string, [string, (c: SmileID, p: object) => Promise<unknown>]> = {
  smart_selfie_registration: ['/v3/registration', (c, p) => c.biometric.enroll({ ...registerArgs, ...p })],
  smart_selfie_compare: ['/v3/compare', (c, p) => c.biometric.compare({ ...compareArgs, ...p })],
};

for (const [product, [path, call]] of Object.entries(allowNewEnrollOperations)) {
  test(`${product}: binds the allow_new_enroll grant to its token and keeps it out of the body`, async () => {
    const { fetch, requests } = routerFetch(accepted);
    await call(new SmileID({ partnerId: '1234', apiKey: 'k', fetch }), {
      allowNewEnroll: true,
      userId: 'user-1',
    });
    const token = requests.find(isToken);
    const job = requests.find((r) => !isToken(r));
    assert.ok(token && job);
    assert.ok(job.url.endsWith(path));
    assert.deepEqual(fields(token), { user_id: 'user-1', product, allow_new_enroll: 'true' });
    assert.doesNotMatch(job.bodyText, /name="allow_new_enroll"/);
    assert.equal(fields(job).user_id, 'user-1');
  });

  test(`${product}: allowNewEnroll false sends no grant`, async () => {
    const { fetch, requests } = routerFetch(accepted);
    await call(new SmileID({ partnerId: '1234', apiKey: 'k', fetch }), {
      allowNewEnroll: false,
      userId: 'user-1',
    });
    assert.deepEqual(fields(requests.find(isToken)!), { user_id: 'user-1', product });
  });

  test(`${product}: the allow_new_enroll grant needs a userId`, () => {
    const { fetch, requests } = routerFetch(accepted);
    const client = new SmileID({ partnerId: '1234', apiKey: 'k', fetch });
    assert.throws(
      () => call(client, { allowNewEnroll: true }),
      (err: unknown) =>
        err instanceof ValidationError && /userId is required when allowNewEnroll/.test(err.message),
    );
    assert.equal(requests.length, 0);
  });

  test(`${product}: a non-boolean allowNewEnroll is rejected`, () => {
    const { fetch, requests } = routerFetch(accepted);
    const client = new SmileID({ partnerId: '1234', apiKey: 'k', fetch });
    assert.throws(
      () => call(client, { allowNewEnroll: 'true' as unknown as boolean, userId: 'user-1' }),
      /allowNewEnroll must be a boolean/,
    );
    assert.equal(requests.length, 0);
  });
}

test('the transport refuses an allow_new_enroll grant without a user', async () => {
  const { fetch, requests } = routerFetch(accepted);
  const transport = new Transport(resolveConfig({ partnerId: '1234', apiKey: 'k', fetch }));
  await assert.rejects(
    () =>
      transport.withAllowNewEnrollGrant().execute({
        method: 'POST',
        path: '/v3/registration',
        authenticated: true,
        needsPartnerIdHeader: false,
        idempotent: false,
      }),
    /userId is required when allowNewEnroll is true/,
  );
  assert.equal(requests.length, 0);
});

test('the transport refuses both grants on one token', async () => {
  const { fetch, requests } = routerFetch(accepted);
  const transport = new Transport(resolveConfig({ partnerId: '1234', apiKey: 'k', fetch }));
  await assert.rejects(
    () =>
      transport.execute(
        {
          method: 'POST',
          path: '/v3/registration',
          authenticated: true,
          needsPartnerIdHeader: false,
          idempotent: false,
          headers: { 'User-ID': 'user-1' },
        },
        { useEnrolledImage: true, allowNewEnroll: true },
      ),
    /useEnrolledImage and allowNewEnroll cannot both be true/,
  );
  assert.equal(requests.length, 0);
});

test('the allow_new_enroll grant does not reach later requests', async () => {
  const { fetch, requests } = routerFetch((req) =>
    req.url.endsWith('/v3/registration') ? accepted() : jobStatus(),
  );
  const client = new SmileID({ partnerId: '1234', apiKey: 'k', fetch });
  await client.biometric.enroll({ ...registerArgs, allowNewEnroll: true, userId: 'user-1' });
  await client.verifications.retrieve(jobId);
  assert.equal(requests.filter(isToken)[1].bodyText, '');
});

for (const value of ['true', 'false', 1, null]) {
  test(`useEnrolledImage ${JSON.stringify(value)} is rejected`, async () => {
    const { fetch, requests } = routerFetch(accepted);
    const client = new SmileID({ partnerId: '1234', apiKey: 'k', fetch });
    assert.throws(
      () =>
        client.biometricKyc.verify({
          ...kycId,
          ...selfie,
          ...person,
          userId: 'user-1',
          useEnrolledImage: value as unknown as boolean,
        }),
      /useEnrolledImage must be a boolean/,
    );
    assert.equal(requests.length, 0);
  });
}

// The token POST is idempotent (spec §2.6): transient failures are retried.
test('token fetch retries a transient 503 then succeeds', async () => {
  const { fetch, requests } = recordingFetch([
    jsonResponse(503, { status: 'Service Unavailable', message: 'try again' }),
    jsonResponse(200, { token: 'tok_1' }),
    jsonResponse(200, {
      status: 'clear',
      job_id: 'job_1',
      user_id: 'user_1',
      message: 'Job completed',
    }),
  ]);
  const client = new SmileID({ partnerId: '1234', apiKey: 'k', fetch });
  const js = await client.verifications.retrieve(jobId);
  assert.equal(js.status, 'clear');
  assert.equal(requests.filter(isToken).length, 2, 'token endpoint retried once after the 503');
});

// Network failures during the token fetch surface as typed ConnectionError.
test('token fetch network failure maps to ConnectionError', async () => {
  const fetch = async (): Promise<Response> => {
    throw new TypeError('fetch failed');
  };
  const client = new SmileID({ partnerId: '1234', apiKey: 'k', fetch });
  await assert.rejects(
    () => client.services.idStatus({ country: 'NG', idType: 'NIN' }),
    ConnectionError,
  );
});

test('the three unauthenticated services calls never fetch a token', async () => {
  const { fetch, tokenCalls } = routerFetch(() => jsonResponse(200, { bank_codes: [] }));
  const client = new SmileID({ partnerId: '1234', apiKey: 'k', fetch });
  await client.services.bankCodes();
  await client.services.supportedIdTypes();
  await client.services.supportedDocuments();
  assert.equal(tokenCalls(), 0);
});
