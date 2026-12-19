/* eslint-env node */
/**
 * Vercel Blob mirror of the game database.
 *
 * Vercel Functions are stateless and may run several instances at once, so the
 * JSON tree cannot live only in one process's memory. Every instance keeps a
 * local cache and uses a single private blob as the source of truth:
 *
 *   - writes are conditional on the last seen ETag (optimistic concurrency),
 *   - reads use `useCache: false` so a write from another instance is visible
 *     immediately,
 *   - the server polls this blob while it has connected sockets.
 *
 * `@vercel/blob` is required lazily so the standalone server keeps working
 * without any Blob credentials.
 */
const BLOB_KEY = process.env.SPY_X_SF_BLOB_KEY || 'spy-x-sf/state.json';

/** True when the server should use a Blob store as shared state. */
const isConfigured = () => {
  if (process.env.SPY_X_SF_BLOB === 'false') return false;
  const forced = process.env.SPY_X_SF_BLOB === 'true';
  if (!process.env.VERCEL && !forced) return false;
  return Boolean(process.env.BLOB_READ_WRITE_TOKEN || process.env.VERCEL_OIDC_TOKEN);
};

const sdk = () => require('@vercel/blob'); // eslint-disable-line global-require

const commonOptions = () => ({ access: 'private' });

// `get()` reports weak validators (`W/"etag"`) while `put({ ifMatch })` expects
// the strong form. Normalise everything to the strong ETag so values returned
// by load() can be fed straight back into conditional writes.
const strongEtag = (etag) => (typeof etag === 'string' ? etag.replace(/^W\//, '') : etag);

/**
 * Read the latest copy from origin storage.
 * Returns `{ status: 'missing' }`, `{ status: 'unchanged', etag }` or
 * `{ status: 'changed', etag, data }`.
 */
const load = async ({ ifNoneMatch } = {}) => {
  const { get } = sdk();
  const options = { ...commonOptions(), useCache: false };
  if (ifNoneMatch) options.ifNoneMatch = ifNoneMatch;
  const result = await get(BLOB_KEY, options);
  if (!result) return { status: 'missing' };
  if (result.statusCode === 304) return { status: 'unchanged', etag: strongEtag(result.blob.etag) };
  const text = await new Response(result.stream).text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (err) {
    throw new Error(`Shared state blob is not valid JSON: ${err.message}`);
  }
  return { status: 'changed', etag: strongEtag(result.blob.etag), data };
};

/**
 * Overwrite the state blob. Pass the ETag returned by the last load/save as
 * `ifMatch` so a concurrent write from another instance is not lost; when it
 * does not match the SDK throws BlobPreconditionFailedError.
 */
const save = async (data, ifMatch, { allowOverwrite = true } = {}) => {
  const { put } = sdk();
  const options = {
    ...commonOptions(),
    contentType: 'application/json',
    // Private blobs accept a minimum cache lifetime of 60 seconds. Reads that
    // must be current pass `useCache: false`; this only helps caches that
    // explicitly ask for the blob.
    cacheControlMaxAge: 60,
    allowOverwrite,
  };
  if (ifMatch) options.ifMatch = strongEtag(ifMatch);
  const result = await put(BLOB_KEY, JSON.stringify(data), options);
  return strongEtag(result.etag);
};

const isPreconditionError = (err) => {
  if (!err) return false;
  if (err.name === 'BlobPreconditionFailedError') return true;
  try {
    const { BlobPreconditionFailedError } = sdk();
    return err instanceof BlobPreconditionFailedError;
  } catch (e) {
    return false;
  }
};

module.exports = {
  BLOB_KEY,
  isConfigured,
  load,
  save,
  isPreconditionError,
};
