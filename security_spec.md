# AttendWise Firestore Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. Every document lives under `/users/{userId}` (or a direct child subcollection `/users/{userId}/...`) where `{userId}` strictly matches `request.auth.uid`.
2. Unverified accounts (`request.auth.token.email_verified != true`) are denied all read/write access to user workspace data.
3. No document may carry extra/shadow fields (`keys().hasOnly(...)` + `keys().hasAll(...)` on create, `affectedKeys().hasOnly(...)` on update).
4. Immutable ownership & creation timestamps: `uid` / `userId` and `createdAt` can never be reassigned or forged (`createdAt == request.time`, `updatedAt == request.time`).
5. Bounded payloads: all strings have explicit `.size()` caps matching `firebase-blueprint.json`; `workingDays` array is bounded to `size() <= 7`.
6. Referenced subject/slot creation requires the parent `/users/{userId}` profile document to exist (`exists(/databases/$(database)/documents/users/$(userId))`).

## 2. The "Dirty Dozen" Payloads (Expected: PERMISSION_DENIED)
1. **Unauthenticated read**: `get(/users/uidA)` with `auth = null`.
2. **Unverified email write**: `create(/users/uidA)` with `auth = { uid: 'uidA', token: { email_verified: false } }`.
3. **Cross-user read (PII leak)**: `get(/users/uidA)` signed in as `uidB`.
4. **Cross-user subject write**: `create(/users/uidA/subjects/1)` signed in as `uidB`.
5. **Identity spoofing inside payload**: `create(/users/uidA/subjects/1, { userId: 'uidB', ... })` signed in as `uidA`.
6. **Shadow/ghost privilege field**: `create(/users/uidA, { ..., role: 'admin', isAdmin: true })`.
7. **Update-gap shadow field**: `update(/users/uidA/subjects/1, { hacked: true })`.
8. **Invalid ID poisoning**: `create(/users/uidA/subjects/..$$badid)` violating `isValidId()`.
9. **Oversized string DoW attack**: `create(/users/uidA/subjects/1, { name: '<5000 chars>' })`.
10. **Forged client timestamp**: `create(/users/uidA/subjects/1, { createdAt: Timestamp(2020-01-01) })` != `request.time`.
11. **Mutating immutable `userId` on update**: `update(/users/uidA/subjects/1, { userId: 'uidB' })`.
12. **Blanket list query scraping**: `list(/users)` signed in as `uidA` (denied at root `/users`).
