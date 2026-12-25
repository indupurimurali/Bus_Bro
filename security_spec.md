# BUS_BRO Firestore Security Specification

## Data Invariants

1. Every `/users/{userId}` document belongs exclusively to the verified Firebase Auth user whose `request.auth.uid == userId`. No other user may read, list, update, or delete another user's profile or PII (`email`).
2. Users cannot self-assign privileged roles on creation (`role == 'commuter'` required) and cannot mutate `uid`, `role`, or `createdAt` after creation.
3. Every `/users/{userId}/searchHistory/{entryId}` document requires the parent `/users/{userId}` profile to exist (Master Gate), enforces `userId == request.auth.uid`, validates string lengths and category enums, and locks `createdAt == request.time`.
4. All document IDs (`userId`, `entryId`) must satisfy `isValidId(id)` (`^[a-zA-Z0-9_\-]+$`, max 128 chars) on single-document operations.
5. Arrays (`savedRouteIds`, `savedStopIds`) are strictly bounded (`<= 20` and `<= 30`) and type-guarded on element zero when non-empty.

## Dirty Dozen Adversarial Payloads (Must Return PERMISSION_DENIED)

1. **Identity Spoofing on Profile Create:** Create `/users/victimUid` as `attackerUid` with `uid: "victimUid"`.
2. **Privilege Escalation on Create:** Create `/users/attackerUid` with `role: "dispatcher"` or `role: "admin"`.
3. **Shadow Ghost Field Injection:** Create `/users/attackerUid` with extra key `isAdmin: true`.
4. **Unverified Email Write:** Write `/users/attackerUid` when `request.auth.token.email_verified == false`.
5. **PII Cross-User Read:** `get(/users/victimUid)` as `attackerUid`.
6. **Profile Collection Enumeration:** `list(/users)` as any signed-in user.
7. **Immutable Field Tampering:** Update `/users/attackerUid` changing `createdAt` or `role`.
8. **Unbounded Array Denial-of-Wallet:** Update `/users/attackerUid` with 25 entries in `savedRouteIds`.
9. **Array Type Poisoning:** Update `/users/attackerUid` with `savedRouteIds: [12345]`.
10. **Orphaned Search History Write:** Create `/users/attackerUid/searchHistory/e1` when parent `/users/attackerUid` does not exist.
11. **Oversized Query Payload:** Create `/users/attackerUid/searchHistory/e1` with `query` length > 120 chars or invalid `category: "sql"`.
12. **Client-Spoofed Timestamp / ID Poisoning:** Create `/users/attackerUid/searchHistory/bad$id` or with client timestamp `createdAt != request.time`.
