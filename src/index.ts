/**
 * @smileid/usesmileid-nodejs — the official Smile ID server-side SDK for JavaScript/TypeScript.
 *
 * ```ts
 * import { SmileID, Consent } from '@smileid/usesmileid-nodejs';
 * ```
 */

export { VERSION } from './version.js';

// Client + configuration.
export { SmileID } from './client/client.js';
export type { SmileIDConfig, FetchLike } from './client/config.js';
export type { BiometricKycParams } from './client/params.js';

// Builders.
export { Consent } from './helpers/consent.js';
export type { ConsentGrantedArgs } from './helpers/consent.js';

// Response models.
export { AcceptedResponse, JobStatus } from './generated/models/index.js';

// Request/response types and enums.
export type {
  Environment,
  BinaryInput,
  RequestOptions,
  WaitOptions,
  Consent as ConsentType,
  UserDetails,
  PartnerParams,
  DeviceDetail,
  MetadataItem,
  OneTimeAmlParams,
  OneTimeAmlSyncParams,
  OneTimeAmlResult,
  AmlPersonMatch,
  AmlMonitoringParams,
  AmlMonitoringNewsParams,
  AmlMonitoringNewsResponse,
  AmlNewsCategory,
  EnhancedKycParams,
  EnhancedKycAddress,
  EnhancedKycIdFields,
  EnhancedKycResult,
  EnhancedKycUserProvidedInfo,
  EnhancedKycSyncParams,
  BasicKycMatchResults,
  BasicKycParams,
  BasicKycResult,
  BasicKycSyncParams,
  MatchVerdict,
  DocumentVerificationParams,
  EnhancedDocumentVerificationParams,
  ResidencyDocumentVerificationParams,
  RegistrationParams,
  AuthenticationParams,
  CompareParams,
  ComparisonImageType,
  ReplayParams,
  FraudReason,
  ReportFraudParams,
  FlagFraudParams,
  ClearFraudParams,
  BankCodesParams,
  BankCodesResponse,
  SupportedIdTypesParams,
  SupportedIdTypesResponse,
  SupportedDocumentsParams,
  SupportedDocumentsResponse,
  IdStatusParams,
  IdStatusResponse,
  ResetIdNumberRateLimitParams,
  ResetIdNumberRateLimitResponse,
  PhoneVerificationParams,
  AddressVerificationParams,
  SmileLinkIdType,
  CreateSmileLinkParams,
  SmileLinkCreated,
  SmileLink,
  SmileLinkJobStats,
  SmileLinkListItem,
  ListSmileLinksParams,
  SmileLinkListResponse,
  UpdateSmileLinkParams,
} from './generated/models/index.js';

// Error hierarchy.
export {
  SmileIDError,
  InvalidRequestError,
  AuthenticationError,
  PaymentRequiredError,
  PermissionError,
  NotFoundError,
  ConflictError,
  PayloadTooLargeError,
  RateLimitError,
  APIError,
  ConnectionError,
  UnexpectedResponseError,
  TimeoutError,
  ValidationError,
} from './errors/index.js';
export type { SmileIDErrorFields } from './errors/index.js';
