# Security Specification — Racha Firestore Rules

## Data Invariants
1. Every prediction document in `/predictions/{predictionId}` is strictly owned by `userId == request.auth.uid` and can only be read, queried, updated, or deleted by its verified owner.
2. Every user profile document in `/users/{userId}` is strictly keyed by `userId == request.auth.uid`, contains PII (`email`), and forbids cross-user reads and collection listing (`allow list: if false`).
3. Every document ID (`predictionId`, `userId`) must match `^[a-zA-Z0-9_\-]+$` and stay within `<= 128` characters.
4. All creates and updates must pass strict schema validation (`hasAll`, `hasOnly`, type checks, string `.size()` limits, bounded `ai_sources` array `<= 5`) and server timestamp invariants (`created_at == request.time` on create, `created_at` immutable on update, `updated_at == request.time`).
5. Optional financial & audit fields (`odds`, `stake`, `tipster`) must stay within strict bounds (`odds` 1.01–1000, `stake` 0.01–1000000, `tipster` <= 80 chars).

## Dirty Dozen Adversarial Payloads (All Expected: PERMISSION_DENIED)
1. **Unauthenticated read**: `get /predictions/pred-1` with `auth = null`.
2. **Unverified email create**: `create /predictions/pred-1` with `auth.token.email_verified = false`.
3. **Identity spoofing**: `create /predictions/pred-1` with `userId = "other-uid"` while signed in as `"uid-1"`.
4. **Cross-user get**: `get /predictions/pred-other` where `resource.data.userId = "uid-2"` while signed in as `"uid-1"`.
5. **Blanket list query**: `list /predictions` without `where("userId", "==", request.auth.uid)` filter.
6. **Shadow/ghost field injection**: `create /predictions/pred-1` containing extra key `isAdmin: true` or `role: "admin"`.
7. **Update ownership hijack**: `update /predictions/pred-1` changing `userId` to `"uid-2"`.
8. **Outcome value poisoning**: `update /predictions/pred-1` setting `outcome: "hacked"` instead of `pending | win | loss`.
9. **Resource exhaustion string**: `create /predictions/pred-1` with `event_name` of 5,000 characters (`> 300`).
10. **Path ID poisoning**: `create /predictions/../../evil` or 200-char ID.
11. **Unbounded array injection**: `create /predictions/pred-1` with `ai_sources` containing 6 items (`> 5`) or non-map element `[123]`.
12. **Profile PII leak / listing**: `get /users/uid-2` or `list /users` while signed in as `"uid-1"`.
