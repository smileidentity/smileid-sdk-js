# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [13.7.0] - 2026-12-18

### Added

- `JobStatus.createdAt`, from the `created_at` field that `GET /v3/status/{job_id}` always returns: when the API generated the status response. It is null when the response lacks it.
- `services.idStatus` takes an optional `sandboxStatus`, for sandbox only. It fakes the provider's state: `online` (the default), `interruption`, `offline` or `no_data` (a 400 no-data error). Production ignores it but still rejects a value not on that list.
- `deviceDetails` option on every entry operation (Enhanced KYC, Basic KYC, document verification, SmartSelfie, Biometric KYC, AML, phone and address verification). Send `[{ name: 'ip', value: '<end user IP>' }]` when you call the API from your own server. The IP is recorded with the job and returned in `deviceSignals.device_details`. Send either `deviceDetails` or `metadata`, not both.
- `DeviceDetail` type.

### Changed

- `userId` is sent in the request body instead of the legacy `User-ID` header on `enhancedKyc.verify`, `enhancedKyc.verifySync`, `documents.verify`, `documents.verifyEnhanced`, `documents.verifyResidency`, `biometricKyc.verify` and `biometric.enroll`. The token still carries the same `user_id`. Method signatures are unchanged.
- `documents.verify`, `documents.verifyEnhanced`, `documents.verifyResidency` and `biometricKyc.verify` no longer send the `SmileID-Partner-ID` header. The API ignored it there, because the token names the partner. The token request still sends it.
- `allowNewEnroll: true` on `biometric.enroll` and `biometric.compare` now takes effect: a passing job replaces the enrolled user's selfie. Until now the SDK sent it in the job body, where the API discards it, so check any call that passes it before you upgrade. It is a token grant, so the SDK now sends it on the `POST /v3/token` request, as it does `useEnrolledImage`. It needs `userId`, which the SDK binds into the same token, and raises `ValidationError` before any request without one or for a value that is not a boolean. A token request with both `allowNewEnroll` and `useEnrolledImage` raises `ValidationError` too.

## [13.6.0] - 2026-12-09

### Added

- `EnhancedKycResult`, the result of `enhancedKyc.verifySync`, now has typed `product`, `createdAt`, `completedAt`, `partnerParams`, `idFields` (`EnhancedKycIdFields`, with a parsed `EnhancedKycAddress`), `userProvidedInfo` (`EnhancedKycUserProvidedInfo`), `consent` and `antifraud`. Each is null when the response lacks it. `body` still holds the whole response.

## [13.5.0] - 2026-12-08

### Added

- `documents.verify`, `documents.verifyEnhanced` and `documents.verifyResidency` take `useEnrolledImage`, which compares the document with the user's enrolled selfie instead of a fresh capture. It needs `userId`, goes on the job's token rather than in the job body, and leaves `selfieImage` out of the request. `livenessImages`, if given, are checked against the enrolled selfie.

### Changed

- `documents.verify`, `documents.verifyEnhanced` and `documents.verifyResidency` no longer require `selfieImage` and `livenessImages`, as the spec has them optional. A missing image is left out of the request. The API still requires them unless the job's token grants `use_enrolled_image`.
- `smileLinks.update` is retried automatically like other idempotent calls. It only changes the link, so a repeat is safe.
- `aml.screenSync` is retried automatically when you pass an `idempotencyKey`, because a repeated key returns the original result. Without a key it is still never retried. A key that is not 16 to 128 characters of `A-Z a-z 0-9 - _` now raises a `ValidationError` before the request is sent.

## [13.4.0] - 2026-12-02

### Added

- `services.resetIdNumberRateLimit` clears the rate limit block on one ID number (`POST /v3/services/id_number_rate_limit_reset`). Its token carries no `product` claim. It is never retried automatically.

## [13.3.0] - 2026-12-01

### Added

- `phone.verify` runs a phone number verification, and `address.verify` an address verification. Both send the result to your callback URL. Their tokens bind the `phone_number_verification` and `address_verification` products.
- `smileLinks.create`, `smileLinks.list`, `smileLinks.retrieve` and `smileLinks.update` manage Smile Links, the hosted verification links you hand to end users. `smileLinks.create` is never retried automatically.
- `BasicKycResult` and `OneTimeAmlResult` have `userId`, `responseSignature` and `responseTimestamp`, from the `User-ID`, `Response-Signature` and `Response-Timestamp` headers of `basicKyc.verifySync` and `aml.screenSync`. `userId` falls back to the body's `user_id` when the header is absent. The SDK does not check the signature.

## [13.2.0] - 2026-11-24

### Added

- `basicKyc.verify` and `basicKyc.verifySync` run a Basic KYC verification, which reports a match verdict for each field you submit. The sync form returns the result directly. Requests mint a token bound to the `basic_kyc` product.
- Every `SmileIDError` raised from an HTTP response now has `jobId`, read from the `SmileID-Job-ID` response header, or null when the response had none. When `basicKyc.verifySync` fails with a 408, 424 or 500 that has a job id, read the job's outcome with `verifications.retrieve(err.jobId)` instead of resubmitting.
- `enhancedKyc.verifySync` runs an Enhanced KYC verification and returns the result directly, as an `EnhancedKycResult`. Its `jobId` and `userId` come from the `SmileID-Job-ID` and `User-ID` response headers, or the body's `job_id` and `user_id` when a header is absent. `responseSignature` and `responseTimestamp` carry the `Response-Signature` and `Response-Timestamp` headers for your own webhook verification code. It is never retried automatically: after a 408, 424 or 500 that has a job id, read the job's outcome with `verifications.retrieve(err.jobId)` instead of resubmitting.
- `BasicKycResult` and `OneTimeAmlResult` have `jobId`, the Smile job id from the `SmileID-Job-ID` response header of `basicKyc.verifySync` and `aml.screenSync`.

## [13.1.0] - 2026-11-19

### Added

- `aml.screen` and `aml.screenSync` run a One-Time AML screening. The sync form returns the result directly and accepts an `idempotencyKey`.
- `aml.monitor` submits an AML Monitoring screening, and `aml.monitoringNews` reads the news items for one person reference.

### Changed

- Retries without a `Retry-After` header now start at a 500 ms backoff, up from 50 ms, to match the Go, Python and Ruby SDKs and ease load on a slow API.
- The token for each request now takes its `product` claim from the spec's `x-smile-token-product` extension. AML requests mint a token bound to `one_time_aml` (`aml.screen`, `aml.screenSync`) or `aml` (`aml.monitor`, `aml.monitoringNews`).

## [13.0.0] - 2026-11-09

This release breaks the 12.x API, so it is a major version. 12.2.0 was never published.

### Breaking changes

- `biometric.authenticate` no longer accepts `useEnrolledImage`. Always send `selfieImage` and `livenessImages`, or use `biometricKyc.verify({ useEnrolledImage: true, userId })` to verify against the enrolled selfie.
- A 401 response is no longer retried with a refreshed token. Handle `AuthenticationError` in your code instead of relying on a retry.
- An empty `userId`, or one with leading or trailing spaces, now raises `ValidationError` before the request is sent. Trim the value and check it is not empty before you call the SDK.

### Changed

- Each request mints its own token, bound to that request's `userId` and product, instead of reusing one cached token.

### Added

- `biometricKyc.verify({ useEnrolledImage: true, userId })` verifies against the user's enrolled selfie; the grant is bound into the job's token and the selfie and liveness images may be omitted.

## [12.1.0] - 2026-10-01

### Added

- Residency document verification: `documents.verifyResidency`. `idType` defaults to `PASSPORT`.

## [12.0.0] - 2026-08-20

First public release.

### Added

- Verification products: Enhanced KYC, Biometric KYC, Document Verification,
  Enhanced Document Verification, and SmartSelfie enrollment,
  authentication and comparison.
- Job status retrieval, including a `waitUntilComplete` helper that polls
  until a job finishes or a timeout is reached.
- Callback replay for completed jobs.
- Fraud reporting, with `flagFraud` and `clearFraud` wrappers.
- Bank codes, supported ID types, supported documents, and ID provider
  status lookups.
- Sandbox and production environments, with a `baseUrl` override for other
  hosts.
- A typed error hierarchy under `SmileIDError`, covering client-side
  validation and every HTTP failure mode.
- Internal token management: fetch, cache until expiry, refresh once on a
  401.
- Retry policy for idempotent operations, honouring `Retry-After`.

[unreleased]: https://github.com/smileidentity/smileid-sdk-js/compare/v13.7.0...HEAD
[13.7.0]: https://github.com/smileidentity/smileid-sdk-js/compare/v13.6.0...v13.7.0
[13.6.0]: https://github.com/smileidentity/smileid-sdk-js/compare/v13.5.0...v13.6.0
[13.5.0]: https://github.com/smileidentity/smileid-sdk-js/compare/v13.4.0...v13.5.0
[13.4.0]: https://github.com/smileidentity/smileid-sdk-js/compare/v13.3.0...v13.4.0
[13.3.0]: https://github.com/smileidentity/smileid-sdk-js/compare/v13.2.0...v13.3.0
[13.2.0]: https://github.com/smileidentity/smileid-sdk-js/compare/v13.1.0...v13.2.0
[13.1.0]: https://github.com/smileidentity/smileid-sdk-js/compare/v13.0.0...v13.1.0
[13.0.0]: https://github.com/smileidentity/smileid-sdk-js/compare/v12.1.0...v13.0.0
[12.1.0]: https://github.com/smileidentity/smileid-sdk-js/compare/v12.0.0...v12.1.0
[12.0.0]: https://github.com/smileidentity/smileid-sdk-js/releases/tag/v12.0.0
