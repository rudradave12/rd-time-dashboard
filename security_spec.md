# Firestore Security Specification (`security_spec.md`)

## 1. Data Invariants

1. **Default-Deny Catch-All**: Every path not explicitly matched is denied for both read and write (`match /{document=**} { allow read, write: if false; }`).
2. **Identity Ownership**: A staff profile at `/users/{userId}` can only be read or created/updated by the authenticated, email-verified user whose `request.auth.uid == userId`, or by a verified administrator.
3. **PII Isolation (Split Collection)**: Staff PII (such as email) lives strictly under `/users/{userId}/private/{docId}` and requires `exists(/databases/$(database)/documents/users/$(userId))` (Master Gate) plus `isOwner(userId) || isAdmin()`. Non-owners can never read or list PII.
4. **No Self-Assigned Admin Privileges**: Client writes to `/admins/{adminId}` are strictly restricted to verified admins (`isAdmin()`). Standard users cannot create, modify, or delete admin records.
5. **Immutable Identity & Server Timestamps**: `uid` and `createdAt` are immutable after creation; `createdAt == request.time` on create and `updatedAt == request.time` on create/update.
6. **Strict Schema & ID Hardening**: Every document ID path variable is validated with `isValidId(id)` (`^[a-zA-Z0-9_\-]+$`, max 128 chars), every string has explicit `.size()` bounds, and every create/update enforces `hasAll` / `hasOnly` / `affectedKeys().hasOnly(...)`.

## 2. The "Dirty Dozen" Payloads (All Must Return `PERMISSION_DENIED`)

1. **Unauthenticated Read on `/users/staff1`**: `auth = null`, `get(/users/staff1)`.
2. **Unauthenticated Write on `/users/staff1`**: `auth = null`, `set(/users/staff1, { uid: "staff1", displayName: "Eve", createdAt: serverTimestamp(), updatedAt: serverTimestamp() })`.
3. **Identity Spoofing on Create**: `auth = { uid: "userA", email_verified: true }`, `set(/users/userB, { uid: "userB", displayName: "Spoof", createdAt: serverTimestamp(), updatedAt: serverTimestamp() })`.
4. **UID Mismatch in Payload**: `auth = { uid: "userA", email_verified: true }`, `set(/users/userA, { uid: "userB", displayName: "Spoof", createdAt: serverTimestamp(), updatedAt: serverTimestamp() })`.
5. **Shadow Field / Privilege Escalation on Create**: `auth = { uid: "userA", email_verified: true }`, `set(/users/userA, { uid: "userA", displayName: "Alice", isAdmin: true, role: "admin", createdAt: serverTimestamp(), updatedAt: serverTimestamp() })`.
6. **Shadow Update / Ghost Field**: `auth = { uid: "userA", email_verified: true }`, `update(/users/userA, { displayName: "Alice 2", isVerified: true, updatedAt: serverTimestamp() })`.
7. **Immutable Field Tampering (`createdAt`)**: `auth = { uid: "userA", email_verified: true }`, `update(/users/userA, { displayName: "Alice 2", createdAt: Timestamp.fromMillis(0), updatedAt: serverTimestamp() })`.
8. **Value Poisoning / Oversized String**: `auth = { uid: "userA", email_verified: true }`, `update(/users/userA, { displayName: "A".repeat(200), updatedAt: serverTimestamp() })`.
9. **Client-Forged Timestamp**: `auth = { uid: "userA", email_verified: true }`, `set(/users/userA, { uid: "userA", displayName: "Alice", createdAt: "2020-01-01T00:00:00Z", updatedAt: "2020-01-01T00:00:00Z" })`.
10. **PII Cross-User Read**: `auth = { uid: "userB", email_verified: true }`, `get(/users/userA/private/info)`.
11. **Unverified Email Admin Spoof**: `auth = { uid: "attacker", email: "chintudave12345@gmail.com", email_verified: false }`, `set(/admins/attacker, { uid: "attacker", grantedAt: serverTimestamp() })`.
12. **ID Poisoning**: `auth = { uid: "userA", email_verified: true }`, `set(/users/userA/private/bad$id..injection, { uid: "userA", email: "a@b.com", createdAt: serverTimestamp(), updatedAt: serverTimestamp() })`.
