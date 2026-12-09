/**
 * Client-side validation performed before a request is sent (spec §5.1, §6.6, §6.11).
 *
 * These raise {@link ValidationError} (a subtype of InvalidRequestError) so a
 * bad call fails fast without a network round trip.
 */

import { ValidationError } from '../errors/index.js';
import type { BiometricKycParams } from '../client/params.js';
import type {
  AmlMonitoringParams,
  AuthenticationParams,
  OneTimeAmlParams,
  ReportFraudParams,
  UserDetails,
} from '../generated/models/index.js';

/**
 * URLs given to the SDK must be absolute https URLs (fleet standard). Applies
 * to the base URL (which additionally may not carry a query or fragment) and
 * to callback URLs, both at construction and per request.
 */
export function assertHttpsUrl(
  value: string,
  label: string,
  opts: { forbidQueryAndFragment?: boolean } = {},
): void {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new ValidationError({ message: `${label} must be an absolute https URL.` });
  }
  if (url.protocol !== 'https:') {
    throw new ValidationError({ message: `${label} must use https.` });
  }
  if (opts.forbidQueryAndFragment && (url.search !== '' || url.hash !== '')) {
    throw new ValidationError({
      message: `${label} must not contain a query string or fragment.`,
    });
  }
}

/** user_details must carry at least one of email / phone_number (spec §5.1). */
export function validateUserDetails(userDetails: UserDetails): void {
  const hasEmail = typeof userDetails.email === 'string' && userDetails.email.length > 0;
  const hasPhone =
    typeof userDetails.phoneNumber === 'string' && userDetails.phoneNumber.length > 0;
  if (!hasEmail && !hasPhone) {
    throw new ValidationError({
      message: 'userDetails requires at least one of email or phoneNumber.',
    });
  }
}

/**
 * report_fraud conditional rules (spec §6.11):
 * - reason is required when isFraud is true;
 * - notes is required when isFraud is false OR reason is OTHER.
 */
export function validateReportFraud(params: ReportFraudParams): void {
  const hasNotes = typeof params.notes === 'string' && params.notes.length > 0;
  if (params.isFraud && !params.reason) {
    throw new ValidationError({
      message: 'reason is required when isFraud is true.',
    });
  }
  if (!params.isFraud && !hasNotes) {
    throw new ValidationError({
      message: 'notes is required when isFraud is false.',
    });
  }
  if (params.reason === 'OTHER' && !hasNotes) {
    throw new ValidationError({
      message: 'notes is required when reason is OTHER.',
    });
  }
  if (typeof params.notes === 'string' && params.notes.length > 500) {
    throw new ValidationError({ message: 'notes must be at most 500 characters.' });
  }
}

function hasImages(params: { selfieImage?: unknown; livenessImages?: unknown }): boolean {
  const hasSelfie = params.selfieImage !== undefined && params.selfieImage !== null;
  const hasLiveness = Array.isArray(params.livenessImages) && params.livenessImages.length > 0;
  return hasSelfie && hasLiveness;
}

/** authentication always requires selfieImage and livenessImages (spec §6.6). */
export function validateAuthentication(params: AuthenticationParams): void {
  if (!hasImages(params)) {
    throw new ValidationError({
      message: 'selfieImage and livenessImages are required.',
    });
  }
}

/**
 * The enrolled-image grant (biometric KYC and document verification): useEnrolledImage must be
 * a boolean, and true requires userId, the user the token binds the grant to. Returns whether
 * the grant is requested.
 */
export function validateEnrolledImageGrant(params: {
  useEnrolledImage?: unknown;
  userId?: string;
}): boolean {
  if (params.useEnrolledImage !== undefined && typeof params.useEnrolledImage !== 'boolean') {
    throw new ValidationError({ message: 'useEnrolledImage must be a boolean.' });
  }
  if (params.useEnrolledImage !== true) return false;
  if (!params.userId) {
    throw new ValidationError({ message: 'userId is required when useEnrolledImage is true.' });
  }
  return true;
}

/**
 * The allow-new-enroll grant (biometric enroll and compare): allowNewEnroll must be a boolean,
 * and true requires userId, the user the token binds the grant to. Returns whether the grant
 * is requested.
 */
export function validateAllowNewEnroll(params: {
  allowNewEnroll?: unknown;
  userId?: string;
}): boolean {
  if (params.allowNewEnroll !== undefined && typeof params.allowNewEnroll !== 'boolean') {
    throw new ValidationError({ message: 'allowNewEnroll must be a boolean.' });
  }
  if (params.allowNewEnroll !== true) return false;
  if (!params.userId) {
    throw new ValidationError({ message: 'userId is required when allowNewEnroll is true.' });
  }
  return true;
}

/**
 * biometric KYC (spec §6.4): useEnrolledImage requires userId and makes the
 * images optional; otherwise selfieImage and livenessImages are required.
 */
export function validateBiometricKyc(params: BiometricKycParams): void {
  if (validateEnrolledImageGrant(params)) return;
  if (!hasImages(params)) {
    throw new ValidationError({
      message: 'selfieImage and livenessImages are required unless useEnrolledImage is true.',
    });
  }
}

/**
 * An idempotency key, when given, must be 16 to 128 characters of A-Z a-z 0-9 - _. A key turns
 * on automatic retries of aml.screenSync, so it must be one the API accepts.
 */
export function validateIdempotencyKey(key: string | undefined): void {
  if (key !== undefined && !/^[A-Za-z0-9_-]{16,128}$/.test(key)) {
    throw new ValidationError({
      message: 'idempotencyKey must be 16 to 128 characters of A-Z a-z 0-9 - _.',
    });
  }
}

/**
 * AML screening (One-Time AML and AML Monitoring): at least one country, at most
 * 20 aliases, a four-digit birth year, userId when searchExistingUser is true,
 * and the usual user details.
 */
export function validateAml(params: OneTimeAmlParams | AmlMonitoringParams): void {
  validateUserDetails(params.userDetails);
  if (!Array.isArray(params.countries) || params.countries.length === 0) {
    throw new ValidationError({ message: 'countries must contain at least one country code.' });
  }
  if (params.aliases !== undefined && params.aliases.length > 20) {
    throw new ValidationError({ message: 'aliases must contain at most 20 entries.' });
  }
  if (params.birthYear !== undefined && !/^\d{4}$/.test(params.birthYear)) {
    throw new ValidationError({ message: 'birthYear must be a four-digit year.' });
  }
  if (params.searchExistingUser === true && !params.userId) {
    throw new ValidationError({ message: 'userId is required when searchExistingUser is true.' });
  }
}
