# @withseam/firebase

Use `firestoreStore({ url, projectId, collections })` to read and set up documents, and
`firebaseAuthStore({ url, projectId })` for users. Use a dedicated test
project or the corresponding Firebase emulators. Firestore resources
are collection paths with document IDs as keys. Firebase Auth uses the
`users` resource, keyed by UID.

Firestore preserves values such as int64 and timestamps in Seam's value
types. Firebase Auth refuses a listing that reaches the configured
`listingCap` because the service may have returned a partial result.

- [Package installation](https://github.com/withseam/seam/blob/main/docs/packages.md)
- [Adapter capabilities and limits](https://github.com/withseam/seam/blob/main/docs/adapters.md#bundled-adapters)
