/**
 * Thin per-operation functions (spec §3, §6).
 *
 * Generator-owned later: each function takes typed camelCase params, maps them
 * to the verbatim snake_case wire (headers / query / path / multipart / JSON),
 * calls the transport, and maps the response back to a public model. All wire
 * field names are snake_case; the mapping boundary lives here.
 */

import { resolveBinary } from '../../helpers/binary.js';
import { buildMultipart, type MultipartPart } from '../../helpers/multipart.js';
import { camelizeKeys } from '../../helpers/case.js';
import { assertHttpsUrl } from '../../helpers/validation.js';
import type { RequestPlan, Transport } from '../../client/transport.js';
import {
  AcceptedResponse,
  JobStatus,
  type AmlMonitoringNewsParams,
  type AmlMonitoringNewsResponse,
  type AmlMonitoringParams,
  type AddressVerificationParams,
  type AuthenticationParams,
  type BankCodesParams,
  type BankCodesResponse,
  type BasicKycParams,
  type BasicKycResult,
  type BasicKycSyncParams,
  type BiometricKycParams,
  type CompareParams,
  type Consent,
  type CreateSmileLinkParams,
  type DocumentVerificationParams,
  type EnhancedDocumentVerificationParams,
  type ResidencyDocumentVerificationParams,
  type EnhancedKycParams,
  type EnhancedKycIdFields,
  type EnhancedKycResult,
  type EnhancedKycUserProvidedInfo,
  type EnhancedKycSyncParams,
  type IdStatusParams,
  type IdStatusResponse,
  type ResetIdNumberRateLimitParams,
  type ResetIdNumberRateLimitResponse,
  type ListSmileLinksParams,
  type DeviceDetail,
  type MetadataItem,
  type OneTimeAmlParams,
  type OneTimeAmlResult,
  type OneTimeAmlSyncParams,
  type PartnerParams,
  type PhoneVerificationParams,
  type RegistrationParams,
  type ReportFraudParams,
  type RequestOptions,
  type SmileLink,
  type SmileLinkIdType,
  type SmileLinkCreated,
  type SmileLinkListResponse,
  type SupportedDocumentsParams,
  type SupportedDocumentsResponse,
  type SupportedIdTypesParams,
  type SupportedIdTypesResponse,
  type UpdateSmileLinkParams,
  type UserDetails,
} from '../models/index.js';

// ---- shared serialization helpers -----------------------------------------

function consentJson(c: Consent): string {
  return JSON.stringify({
    granted: c.granted,
    granted_at: c.grantedAt,
    notice_language: c.noticeLanguage,
    notice_privacy_policy_url: c.noticePrivacyPolicyUrl,
  });
}

function userDetailsJson(u: UserDetails): string {
  const obj: Record<string, unknown> = {
    given_names: u.givenNames,
    last_name: u.lastName,
  };
  if (u.email !== undefined && u.email !== null) obj.email = u.email;
  if (u.phoneNumber !== undefined && u.phoneNumber !== null) obj.phone_number = u.phoneNumber;
  return JSON.stringify(obj);
}

function scalar(name: string, value: string | number | boolean | undefined): MultipartPart[] {
  if (value === undefined) return [];
  const str = typeof value === 'boolean' ? String(value) : String(value);
  return [{ kind: 'scalar', name, value: str }];
}

function jsonPart(name: string, json: string): MultipartPart[] {
  return [{ kind: 'json', name, json }];
}

function optionalJson(
  name: string,
  value: PartnerParams | MetadataItem[] | DeviceDetail[] | undefined,
): MultipartPart[] {
  if (value === undefined) return [];
  return [{ kind: 'json', name, json: JSON.stringify(value) }];
}

type AnyBinaryInput = NonNullable<Parameters<typeof resolveBinary>[0]>;

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

/**
 * selfie_image / liveness_images / comparison_image parts are always
 * image/jpeg on the wire (spec §5.3, cross-SDK policy), regardless of any
 * type carried by the input.
 */
async function jpegPart(
  name: string,
  input: AnyBinaryInput,
  defaultName: string,
): Promise<MultipartPart> {
  const resolved = await resolveBinary(input, defaultName, 'image/jpeg');
  return {
    kind: 'binary',
    name,
    filename: resolved.filename,
    contentType: 'image/jpeg',
    bytes: resolved.bytes,
  };
}

/**
 * document / document_back may be image/jpeg or image/png (spec §5.3). An
 * explicit type on the input wins; otherwise PNG is detected from the file's
 * magic bytes and everything else is treated as JPEG.
 */
async function documentPart(
  name: string,
  input: AnyBinaryInput,
  defaultName: string,
): Promise<MultipartPart> {
  const resolved = await resolveBinary(input, defaultName, '');
  const contentType =
    resolved.contentType !== ''
      ? resolved.contentType
      : resolved.bytes.subarray(0, 4).equals(PNG_MAGIC)
        ? 'image/png'
        : 'image/jpeg';
  return {
    kind: 'binary',
    name,
    filename: resolved.filename,
    contentType,
    bytes: resolved.bytes,
  };
}

async function livenessParts(images: AnyBinaryInput[]): Promise<MultipartPart[]> {
  // Repeated parts, all named liveness_images — never CSV/indexed (spec §5.3).
  return Promise.all(
    images.map((img, i) => jpegPart('liveness_images', img, `liveness${i + 1}.jpg`)),
  );
}

function toAccepted(json: unknown): AcceptedResponse {
  const o = (json ?? {}) as Record<string, unknown>;
  return new AcceptedResponse({
    status: typeof o.status === 'string' ? o.status : '',
    message: typeof o.message === 'string' ? o.message : '',
    jobId: typeof o.job_id === 'string' ? o.job_id : null,
    userId: typeof o.user_id === 'string' ? o.user_id : null,
    createdAt: typeof o.created_at === 'string' ? o.created_at : null,
  });
}

function toJobStatus(json: unknown): JobStatus {
  const o = (json ?? {}) as Record<string, unknown>;
  return new JobStatus({
    status: typeof o.status === 'string' ? o.status : '',
    jobId: typeof o.job_id === 'string' ? o.job_id : null,
    userId: typeof o.user_id === 'string' ? o.user_id : null,
    message: typeof o.message === 'string' ? o.message : null,
  });
}

/**
 * The `User-ID`, `Response-Signature` and `Response-Timestamp` headers of a sync response.
 * The `User-ID` header wins; the body's `user_id` is the fallback. A blank header counts as absent.
 */
function syncResponseHeaders(
  headers: Headers,
  body: Record<string, unknown>,
): { userId: string | null; responseSignature: string | null; responseTimestamp: string | null } {
  return {
    userId: headers.get('user-id')?.trim() || (typeof body.user_id === 'string' ? body.user_id : null),
    responseSignature: headers.get('response-signature'),
    responseTimestamp: headers.get('response-timestamp'),
  };
}

/**
 * Camelizes the typed envelope of a One-Time AML result. The free-form objects
 * keep their wire keys, so partner-supplied keys and provider fields survive.
 */
function toOneTimeAmlResult(
  json: unknown,
  jobId: string | null,
  headers: Headers,
): OneTimeAmlResult {
  // The transport guarantees a JSON object on success.
  const o = json as Record<string, unknown>;
  const { partner_params, consent, antifraud, device_signals, people, ...typed } = o;
  return {
    ...(camelizeKeys(typed) as object),
    ...syncResponseHeaders(headers, o),
    partnerParams: partner_params,
    consent,
    antifraud,
    deviceSignals: device_signals,
    people,
    jobId,
  } as OneTimeAmlResult;
}

/**
 * Types the fields the spec documents for an Enhanced KYC result and keeps the whole body.
 * The `SmileID-Job-ID` and `User-ID` headers win; the body's `job_id` and `user_id` are the
 * fallbacks. A blank header counts as absent.
 */
function toEnhancedKycResult(json: unknown, headers: Headers): EnhancedKycResult {
  // The transport guarantees a JSON object on success.
  const o = json as Record<string, unknown>;
  const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);
  const header = (name: string): string | null => headers.get(name)?.trim() || null;
  const record = (v: unknown): Record<string, unknown> | null =>
    v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  return {
    jobId: header('smileid-job-id') ?? str(o.job_id),
    userId: header('user-id') ?? str(o.user_id),
    status: str(o.status) ?? '',
    message: str(o.message) ?? '',
    reason: str(o.reason),
    kycReceipt: str(o.kyc_receipt),
    responseSignature: headers.get('response-signature'),
    responseTimestamp: headers.get('response-timestamp'),
    product: str(o.product),
    createdAt: str(o.created_at),
    completedAt: str(o.completed_at),
    partnerParams: record(o.partner_params),
    idFields: camelizeKeys(record(o.id_fields)) as EnhancedKycIdFields | null,
    userProvidedInfo: camelizeKeys(record(o.user_provided_info)) as EnhancedKycUserProvidedInfo | null,
    consent: record(o.consent),
    antifraud: record(o.antifraud),
    body: o,
  };
}

/** Camelizes the typed envelope of a Basic KYC result; free-form objects keep their wire keys. */
function toBasicKycResult(json: unknown, jobId: string | null, headers: Headers): BasicKycResult {
  // The transport guarantees a JSON object on success.
  const o = json as Record<string, unknown>;
  const { partner_params, consent, antifraud, device_signals, ...typed } = o;
  return {
    ...(camelizeKeys(typed) as object),
    ...syncResponseHeaders(headers, o),
    partnerParams: partner_params,
    consent,
    antifraud,
    deviceSignals: device_signals,
    jobId,
  } as BasicKycResult;
}

function effectiveCallback(
  paramCb: string | undefined,
  opts: RequestOptions | undefined,
  transport: Transport,
): string | undefined {
  const callback = paramCb ?? opts?.callbackUrl ?? transport.defaultCallbackUrl ?? undefined;
  // Fleet standard: callback URLs must be https; checked before any request
  // (including the token fetch) is made.
  if (callback !== undefined) {
    assertHttpsUrl(callback, 'callbackUrl');
  }
  return callback;
}

/**
 * The callback URL the caller set on this call, without the client default. For sync
 * endpoints, which ignore `callback_url`.
 */
function explicitCallback(
  paramCb: string | undefined,
  opts: RequestOptions | undefined,
): string | undefined {
  const callback = paramCb ?? opts?.callbackUrl;
  if (callback !== undefined) {
    assertHttpsUrl(callback, 'callbackUrl');
  }
  return callback;
}

function planExtras(opts?: RequestOptions): Pick<RequestPlan, 'timeout' | 'signal'> {
  return { timeout: opts?.timeout, signal: opts?.signal };
}

// ---- entry endpoints -------------------------------------------------------

function enhancedKycParts(
  params: EnhancedKycParams,
  callbackUrl: string | undefined,
): MultipartPart[] {
  return [
    ...scalar('country', params.country),
    ...scalar('id_type', params.idType),
    ...scalar('id_number', params.idNumber),
    ...scalar('bank_code', params.bankCode),
    ...scalar('operator', params.operator),
    ...scalar('callback_url', callbackUrl),
    ...jsonPart('user_details', userDetailsJson(params.userDetails)),
    ...jsonPart('consent', consentJson(params.consent)),
    ...optionalJson('partner_params', params.partnerParams),
    ...optionalJson('metadata', params.metadata),
    ...optionalJson('device_details', params.deviceDetails),
  ];
}

export async function enhancedKyc(
  transport: Transport,
  params: EnhancedKycParams,
  opts?: RequestOptions,
): Promise<AcceptedResponse> {
  const result = await transport.execute({
    method: 'POST',
    path: '/v3/enhanced_kyc',
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: false,
    headers: { 'User-ID': params.userId },
    multipart: buildMultipart(
      enhancedKycParts(params, effectiveCallback(params.callbackUrl, opts, transport)),
    ),
    ...planExtras(opts),
  });
  return toAccepted(result.json);
}

export async function enhancedKycSync(
  transport: Transport,
  params: EnhancedKycSyncParams,
  opts?: RequestOptions,
): Promise<EnhancedKycResult> {
  const result = await transport.execute({
    method: 'POST',
    path: '/v3/enhanced_kyc/sync',
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: false, // never auto-retried: a repeat would be a second billed lookup
    headers: { 'User-ID': params.userId },
    multipart: buildMultipart(enhancedKycParts(params, explicitCallback(params.callbackUrl, opts))),
    ...planExtras(opts),
  });
  return toEnhancedKycResult(result.json, result.headers);
}

function basicKycParts(
  params: BasicKycParams,
  callbackUrl: string | undefined,
): MultipartPart[] {
  return [
    ...scalar('country', params.country),
    ...scalar('id_type', params.idType),
    ...scalar('id_number', params.idNumber),
    ...scalar('bank_code', params.bankCode),
    ...scalar('operator', params.operator),
    ...scalar('callback_url', callbackUrl),
    ...jsonPart('user_details', userDetailsJson(params.userDetails)),
    ...jsonPart('consent', consentJson(params.consent)),
    ...optionalJson('partner_params', params.partnerParams),
    ...optionalJson('metadata', params.metadata),
    ...optionalJson('device_details', params.deviceDetails),
  ];
}

export async function basicKyc(
  transport: Transport,
  params: BasicKycParams,
  opts?: RequestOptions,
): Promise<AcceptedResponse> {
  const result = await transport.execute({
    method: 'POST',
    path: '/v3/basic_kyc',
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: false,
    multipart: buildMultipart(
      basicKycParts(params, effectiveCallback(params.callbackUrl, opts, transport)),
    ),
    ...planExtras(opts),
  });
  return toAccepted(result.json);
}

export async function basicKycSync(
  transport: Transport,
  params: BasicKycSyncParams,
  opts?: RequestOptions,
): Promise<BasicKycResult> {
  const result = await transport.execute({
    method: 'POST',
    path: '/v3/basic_kyc/sync',
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: false, // never auto-retried: a repeat would be a second billed lookup
    multipart: buildMultipart(basicKycParts(params, explicitCallback(params.callbackUrl, opts))),
    ...planExtras(opts),
  });
  return toBasicKycResult(result.json, result.jobId, result.headers);
}

export async function documentVerification(
  transport: Transport,
  params: DocumentVerificationParams,
  opts?: RequestOptions,
): Promise<AcceptedResponse> {
  const parts: MultipartPart[] = [
    ...scalar('country', params.country),
    ...scalar('id_type', params.idType),
    ...scalar('callback_url', effectiveCallback(params.callbackUrl, opts, transport)),
    ...(params.selfieImage !== undefined
      ? [await jpegPart('selfie_image', params.selfieImage, 'selfie.jpg')]
      : []),
    ...(params.livenessImages !== undefined ? await livenessParts(params.livenessImages) : []),
    await documentPart('document', params.document, 'document.jpg'),
    ...(params.documentBack
      ? [await documentPart('document_back', params.documentBack, 'document_back.jpg')]
      : []),
    ...jsonPart('user_details', userDetailsJson(params.userDetails)),
    ...jsonPart('consent', consentJson(params.consent)),
    ...optionalJson('partner_params', params.partnerParams),
    ...optionalJson('metadata', params.metadata),
    ...optionalJson('device_details', params.deviceDetails),
  ];
  const result = await transport.execute({
    method: 'POST',
    path: '/v3/document_verification',
    authenticated: true,
    needsPartnerIdHeader: true,
    idempotent: false,
    headers: { 'User-ID': params.userId },
    multipart: buildMultipart(parts),
    ...planExtras(opts),
  });
  return toAccepted(result.json);
}

export async function enhancedDocumentVerification(
  transport: Transport,
  params: EnhancedDocumentVerificationParams,
  opts?: RequestOptions,
): Promise<AcceptedResponse> {
  const parts: MultipartPart[] = [
    ...scalar('country', params.country),
    ...scalar('id_type', params.idType),
    ...scalar('callback_url', effectiveCallback(params.callbackUrl, opts, transport)),
    ...(params.selfieImage !== undefined
      ? [await jpegPart('selfie_image', params.selfieImage, 'selfie.jpg')]
      : []),
    ...(params.livenessImages !== undefined ? await livenessParts(params.livenessImages) : []),
    await documentPart('document', params.document, 'document.jpg'),
    ...(params.documentBack
      ? [await documentPart('document_back', params.documentBack, 'document_back.jpg')]
      : []),
    ...jsonPart('user_details', userDetailsJson(params.userDetails)),
    ...jsonPart('consent', consentJson(params.consent)),
    ...optionalJson('partner_params', params.partnerParams),
    ...optionalJson('metadata', params.metadata),
    ...optionalJson('device_details', params.deviceDetails),
  ];
  const result = await transport.execute({
    method: 'POST',
    path: '/v3/enhanced_document_verification',
    authenticated: true,
    needsPartnerIdHeader: true,
    idempotent: false,
    headers: { 'User-ID': params.userId },
    multipart: buildMultipart(parts),
    ...planExtras(opts),
  });
  return toAccepted(result.json);
}

export async function residencyDocumentVerification(
  transport: Transport,
  params: ResidencyDocumentVerificationParams,
  opts?: RequestOptions,
): Promise<AcceptedResponse> {
  const parts: MultipartPart[] = [
    ...scalar('country', params.country),
    ...scalar('id_type', params.idType ?? 'PASSPORT'),
    ...scalar('callback_url', effectiveCallback(params.callbackUrl, opts, transport)),
    ...(params.selfieImage !== undefined
      ? [await jpegPart('selfie_image', params.selfieImage, 'selfie.jpg')]
      : []),
    ...(params.livenessImages !== undefined ? await livenessParts(params.livenessImages) : []),
    await documentPart('document', params.document, 'document.jpg'),
    ...(params.documentBack
      ? [await documentPart('document_back', params.documentBack, 'document_back.jpg')]
      : []),
    await documentPart('visa', params.visa, 'visa.jpg'),
    ...jsonPart('user_details', userDetailsJson(params.userDetails)),
    ...jsonPart('consent', consentJson(params.consent)),
    ...optionalJson('partner_params', params.partnerParams),
    ...optionalJson('metadata', params.metadata),
    ...optionalJson('device_details', params.deviceDetails),
  ];
  const result = await transport.execute({
    method: 'POST',
    path: '/v3/residency_document_verification',
    authenticated: true,
    needsPartnerIdHeader: true,
    idempotent: false,
    headers: { 'User-ID': params.userId },
    multipart: buildMultipart(parts),
    ...planExtras(opts),
  });
  return toAccepted(result.json);
}

export async function biometricKyc(
  transport: Transport,
  params: BiometricKycParams,
  opts?: RequestOptions,
): Promise<AcceptedResponse> {
  const parts: MultipartPart[] = [
    ...scalar('country', params.country),
    ...scalar('id_type', params.idType),
    ...scalar('id_number', params.idNumber),
    ...scalar('sandbox_result', params.sandboxResult),
    ...scalar('callback_url', effectiveCallback(params.callbackUrl, opts, transport)),
    ...(params.selfieImage
      ? [await jpegPart('selfie_image', params.selfieImage, 'selfie.jpg')]
      : []),
    ...(params.livenessImages ? await livenessParts(params.livenessImages) : []),
    ...jsonPart('user_details', userDetailsJson(params.userDetails)),
    ...jsonPart('consent', consentJson(params.consent)),
    ...optionalJson('partner_params', params.partnerParams),
    ...optionalJson('metadata', params.metadata),
    ...optionalJson('device_details', params.deviceDetails),
  ];
  const result = await transport.execute({
    method: 'POST',
    path: '/v3/biometric_kyc',
    authenticated: true,
    needsPartnerIdHeader: true,
    idempotent: false,
    headers: { 'User-ID': params.userId },
    multipart: buildMultipart(parts),
    ...planExtras(opts),
  });
  return toAccepted(result.json);
}

export async function registration(
  transport: Transport,
  params: RegistrationParams,
  opts?: RequestOptions,
): Promise<AcceptedResponse> {
  const parts: MultipartPart[] = [
    ...scalar('allow_new_enroll', params.allowNewEnroll),
    ...scalar('sandbox_result', params.sandboxResult),
    ...scalar('callback_url', effectiveCallback(params.callbackUrl, opts, transport)),
    await jpegPart('selfie_image', params.selfieImage, 'selfie.jpg'),
    ...(await livenessParts(params.livenessImages)),
    ...jsonPart('user_details', userDetailsJson(params.userDetails)),
    ...jsonPart('consent', consentJson(params.consent)),
    ...optionalJson('partner_params', params.partnerParams),
    ...optionalJson('metadata', params.metadata),
    ...optionalJson('device_details', params.deviceDetails),
  ];
  const result = await transport.execute({
    method: 'POST',
    path: '/v3/registration',
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: false,
    headers: { 'User-ID': params.userId },
    multipart: buildMultipart(parts),
    ...planExtras(opts),
  });
  return toAccepted(result.json);
}

export async function authentication(
  transport: Transport,
  params: AuthenticationParams,
  opts?: RequestOptions,
): Promise<AcceptedResponse> {
  // user_id is a body field here (required), not the User-ID header (spec §6.6).
  const parts: MultipartPart[] = [
    ...scalar('user_id', params.userId),
    ...scalar('sandbox_result', params.sandboxResult),
    ...scalar('callback_url', effectiveCallback(params.callbackUrl, opts, transport)),
    await jpegPart('selfie_image', params.selfieImage, 'selfie.jpg'),
    ...(await livenessParts(params.livenessImages)),
    ...jsonPart('user_details', userDetailsJson(params.userDetails)),
    ...jsonPart('consent', consentJson(params.consent)),
    ...optionalJson('partner_params', params.partnerParams),
    ...optionalJson('metadata', params.metadata),
    ...optionalJson('device_details', params.deviceDetails),
  ];
  const result = await transport.execute({
    method: 'POST',
    path: '/v3/authentication',
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: false,
    multipart: buildMultipart(parts),
    ...planExtras(opts),
  });
  return toAccepted(result.json);
}

export async function compare(
  transport: Transport,
  params: CompareParams,
  opts?: RequestOptions,
): Promise<AcceptedResponse> {
  // user_id is an optional body field here (spec §6.7).
  const parts: MultipartPart[] = [
    ...scalar('comparison_image_type', params.comparisonImageType),
    ...scalar('allow_new_enroll', params.allowNewEnroll),
    ...scalar('user_id', params.userId),
    ...scalar('sandbox_result', params.sandboxResult),
    ...scalar('callback_url', effectiveCallback(params.callbackUrl, opts, transport)),
    await jpegPart('selfie_image', params.selfieImage, 'selfie.jpg'),
    await jpegPart('comparison_image', params.comparisonImage, 'comparison.jpg'),
    ...(params.livenessImages ? await livenessParts(params.livenessImages) : []),
    ...jsonPart('user_details', userDetailsJson(params.userDetails)),
    ...jsonPart('consent', consentJson(params.consent)),
    ...optionalJson('partner_params', params.partnerParams),
    ...optionalJson('metadata', params.metadata),
    ...optionalJson('device_details', params.deviceDetails),
  ];
  const result = await transport.execute({
    method: 'POST',
    path: '/v3/compare',
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: false,
    multipart: buildMultipart(parts),
    ...planExtras(opts),
  });
  return toAccepted(result.json);
}

// ---- AML --------------------------------------------------------------------

function amlParts(
  params: OneTimeAmlParams | AmlMonitoringParams,
  opts: RequestOptions | undefined,
  transport: Transport,
): MultipartPart[] {
  return [
    ...scalar('full_name', params.fullName),
    ...scalar('birth_year', params.birthYear),
    ...scalar('strict_match', params.strictMatch),
    ...scalar('search_existing_user', params.searchExistingUser),
    ...scalar('user_id', params.userId),
    ...scalar('callback_url', effectiveCallback(params.callbackUrl, opts, transport)),
    // Arrays travel as one JSON-encoded string: multipart has no array encoding.
    ...jsonPart('countries', JSON.stringify(params.countries)),
    ...(params.aliases ? jsonPart('aliases', JSON.stringify(params.aliases)) : []),
    ...jsonPart('user_details', userDetailsJson(params.userDetails)),
    ...jsonPart('consent', consentJson(params.consent)),
    ...optionalJson('partner_params', params.partnerParams),
    ...optionalJson('metadata', params.metadata),
    ...optionalJson('device_details', params.deviceDetails),
  ];
}

export async function oneTimeAml(
  transport: Transport,
  params: OneTimeAmlParams,
  opts?: RequestOptions,
): Promise<AcceptedResponse> {
  const result = await transport.execute({
    method: 'POST',
    path: '/v3/aml',
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: false,
    multipart: buildMultipart(amlParts(params, opts, transport)),
    ...planExtras(opts),
  });
  return toAccepted(result.json);
}

export async function oneTimeAmlSync(
  transport: Transport,
  params: OneTimeAmlSyncParams,
  opts?: RequestOptions,
): Promise<OneTimeAmlResult> {
  const result = await transport.execute({
    method: 'POST',
    path: '/v3/aml/sync',
    authenticated: true,
    needsPartnerIdHeader: false,
    // Retried only with an idempotency key: the key makes a repeat return the original
    // result. Without one, a repeat would be a second billed screening.
    idempotent: params.idempotencyKey !== undefined,
    headers: { 'SmileID-Idempotency-Key': params.idempotencyKey },
    multipart: buildMultipart(amlParts(params, opts, transport)),
    ...planExtras(opts),
  });
  return toOneTimeAmlResult(result.json, result.jobId, result.headers);
}

export async function amlMonitoring(
  transport: Transport,
  params: AmlMonitoringParams,
  opts?: RequestOptions,
): Promise<AcceptedResponse> {
  const result = await transport.execute({
    method: 'POST',
    path: '/v3/aml/monitoring',
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: false,
    multipart: buildMultipart(amlParts(params, opts, transport)),
    ...planExtras(opts),
  });
  return toAccepted(result.json);
}

export async function amlMonitoringNews(
  transport: Transport,
  jobId: string,
  reference: string,
  params: AmlMonitoringNewsParams,
  opts?: RequestOptions,
): Promise<AmlMonitoringNewsResponse> {
  const result = await transport.execute({
    method: 'GET',
    path: `/v3/aml/monitoring/${encodeURIComponent(jobId)}/news/${encodeURIComponent(reference)}`,
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: true,
    query: {
      news_category: params.newsCategory,
      page: params.page === undefined ? undefined : String(params.page),
      limit: params.limit === undefined ? undefined : String(params.limit),
    },
    ...planExtras(opts),
  });
  return camelizeKeys(result.json) as AmlMonitoringNewsResponse;
}

// ---- status / replay / fraud ----------------------------------------------

export async function verificationStatus(
  transport: Transport,
  jobId: string,
  opts?: RequestOptions,
): Promise<JobStatus> {
  const result = await transport.execute({
    method: 'GET',
    path: `/v3/status/${encodeURIComponent(jobId)}`,
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: true,
    allow404: true, // 404 returns a JobStatus body (spec §6.8), never raises.
    ...planExtras(opts),
  });
  return toJobStatus(result.json);
}

export async function replayCallback(
  transport: Transport,
  jobId: string,
  params?: { callbackUrl?: string },
  opts?: RequestOptions,
): Promise<AcceptedResponse> {
  const callbackUrl = effectiveCallback(params?.callbackUrl, opts, transport);
  const result = await transport.execute({
    method: 'POST',
    path: `/v3/replay/${encodeURIComponent(jobId)}`,
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: false, // never auto-retried (spec §2.6, §6.10)
    // Multipart per the corrected replay spec (other content types get a 415);
    // no override means no body at all.
    ...(callbackUrl
      ? { multipart: buildMultipart([{ kind: 'scalar', name: 'callback_url', value: callbackUrl }]) }
      : {}),
    ...planExtras(opts),
  });
  return toAccepted(result.json);
}

export async function reportFraud(
  transport: Transport,
  userId: string,
  params: ReportFraudParams,
  opts?: RequestOptions,
): Promise<AcceptedResponse> {
  const parts: MultipartPart[] = [
    ...scalar('is_fraud', params.isFraud),
    ...scalar('reported_by', params.reportedBy),
    ...scalar('reason', params.reason),
    ...scalar('notes', params.notes),
  ];
  const result = await transport.execute({
    method: 'POST',
    path: `/v3/users/${encodeURIComponent(userId)}/report_fraud`,
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: false, // never auto-retried (spec §2.6)
    multipart: buildMultipart(parts),
    ...planExtras(opts),
  });
  return toAccepted(result.json);
}

// ---- services --------------------------------------------------------------

export async function bankCodes(
  transport: Transport,
  params?: BankCodesParams,
  opts?: RequestOptions,
): Promise<BankCodesResponse> {
  const result = await transport.execute({
    method: 'GET',
    path: '/v3/services/bank_codes',
    authenticated: false,
    needsPartnerIdHeader: false,
    idempotent: true,
    query: { country: params?.country },
    ...planExtras(opts),
  });
  return camelizeKeys(result.json) as BankCodesResponse;
}

export async function supportedIdTypes(
  transport: Transport,
  params?: SupportedIdTypesParams,
  opts?: RequestOptions,
): Promise<SupportedIdTypesResponse> {
  const result = await transport.execute({
    method: 'GET',
    path: '/v3/services/supported_id_types',
    authenticated: false,
    needsPartnerIdHeader: false,
    idempotent: true,
    query: { country: params?.country },
    ...planExtras(opts),
  });
  return camelizeKeys(result.json) as SupportedIdTypesResponse;
}

export async function supportedDocuments(
  transport: Transport,
  params?: SupportedDocumentsParams,
  opts?: RequestOptions,
): Promise<SupportedDocumentsResponse> {
  const result = await transport.execute({
    method: 'GET',
    path: '/v3/services/supported_documents',
    authenticated: false,
    needsPartnerIdHeader: false,
    idempotent: true,
    query: {
      continent: params?.continent,
      country_code: params?.countryCode,
      locale: params?.locale,
    },
    ...planExtras(opts),
  });
  return camelizeKeys(result.json) as SupportedDocumentsResponse;
}

export async function idStatus(
  transport: Transport,
  params: IdStatusParams,
  opts?: RequestOptions,
): Promise<IdStatusResponse> {
  const result = await transport.execute({
    method: 'GET',
    path: '/v3/services/id_status',
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: true,
    query: { country: params.country, id_type: params.idType },
    ...planExtras(opts),
  });
  return camelizeKeys(result.json) as IdStatusResponse;
}

export async function resetIdNumberRateLimit(
  transport: Transport,
  params: ResetIdNumberRateLimitParams,
  opts?: RequestOptions,
): Promise<ResetIdNumberRateLimitResponse> {
  const parts: MultipartPart[] = [
    ...scalar('country', params.country),
    ...scalar('id_type', params.idType),
    ...scalar('id_number', params.idNumber),
  ];
  const result = await transport.execute({
    method: 'POST',
    path: '/v3/services/id_number_rate_limit_reset',
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: false,
    multipart: buildMultipart(parts),
    ...planExtras(opts),
  });
  return camelizeKeys(result.json) as ResetIdNumberRateLimitResponse;
}

// ---- phone and address verification -----------------------------------------

export async function phoneVerification(
  transport: Transport,
  params: PhoneVerificationParams,
  opts?: RequestOptions,
): Promise<AcceptedResponse> {
  // user_id is an optional body field here, not the User-ID header.
  const parts: MultipartPart[] = [
    ...scalar('country', params.country),
    ...scalar('phone_number', params.phoneNumber),
    ...scalar('operator', params.operator),
    ...scalar('id_number', params.idNumber),
    ...scalar('user_id', params.userId),
    ...scalar('callback_url', effectiveCallback(params.callbackUrl, opts, transport)),
    ...jsonPart('user_details', userDetailsJson(params.userDetails)),
    ...jsonPart('consent', consentJson(params.consent)),
    ...optionalJson('partner_params', params.partnerParams),
    ...optionalJson('metadata', params.metadata),
    ...optionalJson('device_details', params.deviceDetails),
  ];
  const result = await transport.execute({
    method: 'POST',
    path: '/v3/phone',
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: false,
    multipart: buildMultipart(parts),
    ...planExtras(opts),
  });
  return toAccepted(result.json);
}

export async function addressVerification(
  transport: Transport,
  params: AddressVerificationParams,
  opts?: RequestOptions,
): Promise<AcceptedResponse> {
  // user_id is an optional body field here, not the User-ID header.
  const parts: MultipartPart[] = [
    ...scalar('address', params.address),
    ...scalar('country', params.country),
    ...scalar('id_number', params.idNumber),
    ...scalar('utility_number', params.utilityNumber),
    ...scalar('utility_provider', params.utilityProvider),
    ...scalar('utility_type', params.utilityType),
    ...scalar('user_id', params.userId),
    ...scalar('callback_url', effectiveCallback(params.callbackUrl, opts, transport)),
    ...jsonPart('user_details', userDetailsJson(params.userDetails)),
    ...jsonPart('consent', consentJson(params.consent)),
    ...optionalJson('partner_params', params.partnerParams),
    ...optionalJson('metadata', params.metadata),
    ...optionalJson('device_details', params.deviceDetails),
  ];
  const result = await transport.execute({
    method: 'POST',
    path: '/v3/address',
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: false,
    multipart: buildMultipart(parts),
    ...planExtras(opts),
  });
  return toAccepted(result.json);
}

// ---- Smile Links ---------------------------------------------------------------

function idTypesJson(idTypes: SmileLinkIdType[]): string {
  return JSON.stringify(
    idTypes.map((t) => ({
      country: t.country,
      id_type: t.idType,
      verification_method: t.verificationMethod,
    })),
  );
}

/** Camelizes a link resource; `partner_params` keeps the caller's own keys. */
function toSmileLink<T extends SmileLink>(json: unknown): T {
  // The transport guarantees a JSON object on success.
  const { partner_params, ...typed } = json as Record<string, unknown>;
  return {
    ...(camelizeKeys(typed) as object),
    ...(partner_params === undefined ? {} : { partnerParams: partner_params }),
  } as T;
}

export async function createSmileLink(
  transport: Transport,
  params: CreateSmileLinkParams,
  opts?: RequestOptions,
): Promise<SmileLinkCreated> {
  const parts: MultipartPart[] = [
    ...jsonPart('id_types', idTypesJson(params.idTypes)),
    ...scalar('name', params.name),
    ...scalar('company_name', params.companyName),
    ...scalar('notice_privacy_policy_url', params.noticePrivacyPolicyUrl),
    ...scalar('is_single_use', params.isSingleUse),
    ...scalar('callback_url', effectiveCallback(params.callbackUrl, opts, transport)),
    ...scalar('description', params.description),
    ...scalar('expires_at', params.expiresAt),
    ...scalar('logo_url', params.logoUrl),
    ...scalar('redirect_url', params.redirectUrl),
    ...scalar('theme_color', params.themeColor),
    ...optionalJson('partner_params', params.partnerParams),
    ...scalar('user_id', params.userId),
  ];
  const result = await transport.execute({
    method: 'POST',
    path: '/v3/smile_links',
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: false, // never auto-retried: a repeat would create a second link
    multipart: buildMultipart(parts),
    ...planExtras(opts),
  });
  return camelizeKeys(result.json) as SmileLinkCreated;
}

export async function listSmileLinks(
  transport: Transport,
  params?: ListSmileLinksParams,
  opts?: RequestOptions,
): Promise<SmileLinkListResponse> {
  const result = await transport.execute({
    method: 'GET',
    path: '/v3/smile_links',
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: true,
    query: {
      limit: params?.limit === undefined ? undefined : String(params.limit),
      page: params?.page === undefined ? undefined : String(params.page),
      single_use: params?.singleUse === undefined ? undefined : String(params.singleUse),
    },
    ...planExtras(opts),
  });
  const o = result.json as { links?: unknown[]; meta?: unknown };
  return {
    ...(camelizeKeys({ meta: o.meta }) as object),
    links: (o.links ?? []).map((link) => toSmileLink(link)),
  } as SmileLinkListResponse;
}

export async function getSmileLink(
  transport: Transport,
  refId: string,
  opts?: RequestOptions,
): Promise<SmileLink> {
  const result = await transport.execute({
    method: 'GET',
    path: `/v3/smile_links/${encodeURIComponent(refId)}`,
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: true,
    ...planExtras(opts),
  });
  return toSmileLink(result.json);
}

export async function updateSmileLink(
  transport: Transport,
  refId: string,
  params: UpdateSmileLinkParams,
  opts?: RequestOptions,
): Promise<SmileLink> {
  const parts: MultipartPart[] = [
    ...(params.idTypes ? jsonPart('id_types', idTypesJson(params.idTypes)) : []),
    ...scalar('is_disabled', params.isDisabled),
  ];
  const result = await transport.execute({
    method: 'PUT',
    path: `/v3/smile_links/${encodeURIComponent(refId)}`,
    authenticated: true,
    needsPartnerIdHeader: false,
    idempotent: true, // a plain update with no emails, webhooks or charges, so a repeat is safe
    multipart: buildMultipart(parts),
    ...planExtras(opts),
  });
  return toSmileLink(result.json);
}
