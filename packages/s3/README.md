# Seam S3 storage

`@withseam/s3` connects Seam to a configured S3-compatible endpoint and a list of
general-purpose buckets. The `objects` resource is keyed by `bucket` and `key`.
It exposes content as `Bytes`, media type, lowercase user metadata, size and
last modification time. A bucket is needed for every independent scope.

Setup creates new objects using `If-None-Match: *`. It reads the stored object
back and verifies the fixture. Discovery follows every page and uses the
listed ETag as a conditional read validator. The adapter checks returned bytes
against the reported length. ETags are opaque validators. A failing request,
incomplete list, or object with Content-Encoding is an error.

The integration suite verifies these operations with RustFS 1.0.7. It uses
the AWS S3 [ListObjectsV2](https://docs.aws.amazon.com/AmazonS3/latest/API/API_ListObjectsV2.html),
[GetObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_GetObject.html)
and [PutObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_PutObject.html)
contracts. The suite does not connect to AWS or Garage. Use an isolated bucket
or fixture namespace during a test. A listing and multiple object reads do
not provide an atomic snapshot while other writers are active.

Seam treats the bucket and key as the resource's location. This adapter does
not clean up fixtures or identify ownership of a version after overwrite.
Configure `buckets` and use test credentials. In CI, RustFS is pinned by image
digest, and `SEAM_TEST_S3_URL` must point to that local test service.

For a local example, install the `@withseam/core` and `@withseam/s3` tarballs in a new
project using the [local build guide](https://github.com/withseam/seam/blob/main/docs/packages.md). Create a `seam-test` bucket on the local RustFS service, then run
[`s3.mjs`](https://github.com/withseam/seam/blob/main/examples/s3.mjs) from that project. The example writes one
object with a unique key.
