/**
 * Image storage lives on Azure Blob Storage.
 *
 * These tests lock that in: an upload must produce an Azure Blob URL, the blob
 * name must carry the per-type folder prefix that keeps job images apart from
 * profile images, and deletion must work whether the caller kept the blob name
 * or only the stored URL (the legacy Hero.image case).
 *
 * The Azure SDK is mocked, so this runs offline and fast. A separate live check
 * against a real account was run manually; this is the always-on regression guard.
 */

// The module reads AZURE_CONTAINER_NAME at require-time, so pin it BEFORE require.
process.env.AZURE_CONTAINER_NAME = 'test-images';
process.env.AZURE_STORAGE_CONNECTION_STRING =
  'DefaultEndpointsProtocol=https;AccountName=acct;AccountKey=' +
  Buffer.from('key').toString('base64') +
  '==;EndpointSuffix=core.windows.net';

// In-memory stand-in for the container: blobName -> { data, contentType }.
const store = new Map();

// Mock the Azure SDK. getBlockBlobClient(name).url mirrors the real URL shape so
// blobNameFromUrl can round-trip it.
jest.mock('@azure/storage-blob', () => {
  const ACCOUNT = 'acct';
  const container = 'test-images';
  return {
    BlobServiceClient: {
      fromConnectionString: () => ({
        getContainerClient: () => ({
          url: `https://${ACCOUNT}.blob.core.windows.net/${container}`,
          getBlobClient: (blobName) => ({
            getProperties: async () => {
              if (!store.has(blobName)) throw new Error('BlobNotFound');
              return { contentLength: store.get(blobName).data.length };
            },
            downloadToBuffer: async () => store.get(blobName).data,
          }),
          getBlockBlobClient: (blobName) => ({
            url: `https://${ACCOUNT}.blob.core.windows.net/${container}/${blobName
              .split('/')
              .map(encodeURIComponent)
              .join('/')}`,
            uploadData: async (data, opts) => {
              store.set(blobName, {
                data,
                contentType: opts?.blobHTTPHeaders?.blobContentType,
              });
            },
            deleteIfExists: async () => {
              const existed = store.has(blobName);
              store.delete(blobName);
              return { succeeded: existed };
            },
            exists: async () => store.has(blobName),
          }),
        }),
      }),
    },
  };
});

const {
  uploadBufferToAzure,
  uploadToAzure,
  deleteFromAzure,
  blobNameFromUrl,
  downloadOwnBlob,
  containerName,
} = require('../utils/azureUpload');

// Real signatures: the stored type comes from these bytes, not from name/mimetype.
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const WEBP = Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1');
const file = (name = 'photo.png', mimetype = 'image/png', buffer = PNG) => ({
  buffer,
  originalname: name,
  mimetype,
});

beforeEach(() => store.clear());

describe('uploadBufferToAzure', () => {
  it('returns an Azure Blob URL', async () => {
    const { url } = await uploadBufferToAzure(file(), 'job_images');
    // Positive check: the URL must be an Azure Blob endpoint. Anything from a
    // different storage provider fails this and never reaches the DB.
    expect(url.startsWith('https://acct.blob.core.windows.net/')).toBe(true);
  });

  it('names the blob "<folder>/<uuid>.<ext>" and actually stores it', async () => {
    const { url, blobName } = await uploadBufferToAzure(file('a.png'), 'job_images');
    expect(blobName).toMatch(
      /^job_images\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.png$/
    );
    expect(store.has(blobName)).toBe(true);
    // The URL and the blob name describe the same object.
    expect(blobNameFromUrl(url)).toBe(blobName);
  });

  it('keeps job and profile uploads in separate folders', async () => {
    const job = await uploadBufferToAzure(file(), 'job_images');
    const profile = await uploadBufferToAzure(file(), 'profile_images/user123');
    expect(job.blobName.startsWith('job_images/')).toBe(true);
    expect(profile.blobName.startsWith('profile_images/user123/')).toBe(true);
  });

  it('stores the content type the bytes prove, not the one the client sent', async () => {
    const { blobName } = await uploadBufferToAzure(file('x.png', 'image/png', WEBP), 'hero');
    expect(store.get(blobName).contentType).toBe('image/webp');
    expect(blobName.endsWith('.webp')).toBe(true);
  });

  it('never takes the extension from the file name', async () => {
    const noExt = await uploadBufferToAzure(file('noext'), 'hero');
    expect(noExt.blobName).toMatch(/^hero\/[0-9a-f-]{36}\.png$/);
    const weird = await uploadBufferToAzure(file('a.b/../c.html'), 'hero');
    expect(weird.blobName).toMatch(/^hero\/[0-9a-f-]{36}\.png$/);
  });

  it('refuses bytes that are not JPEG/PNG/WebP/PDF (SVG labelled image/png)', async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
    );
    await expect(
      uploadBufferToAzure(file('a.png', 'image/png', svg), 'hero')
    ).rejects.toMatchObject({
      code: 'INVALID_FILE_TYPE',
    });
    expect(store.size).toBe(0);
  });
});

describe('uploadToAzure (URL-only helper)', () => {
  it('returns just the Azure URL string', async () => {
    const url = await uploadToAzure(file(), 'report-evidence');
    expect(typeof url).toBe('string');
    expect(url).toContain('.blob.core.windows.net');
    expect(blobNameFromUrl(url).startsWith('report-evidence/')).toBe(true);
  });
});

describe('blobNameFromUrl', () => {
  const base = `https://acct.blob.core.windows.net/${containerName}`;

  it('maps a stored URL back to its blob name', () => {
    expect(blobNameFromUrl(`${base}/hero/uuid.jpg`)).toBe('hero/uuid.jpg');
    expect(blobNameFromUrl(`${base}/orders/64abc/evidence/x.png`)).toBe(
      'orders/64abc/evidence/x.png'
    );
  });

  it('decodes URL-encoded segments', () => {
    expect(blobNameFromUrl(`${base}/job%20images/a.jpg`)).toBe('job images/a.jpg');
  });

  it('returns null for foreign or malformed URLs', () => {
    expect(blobNameFromUrl('https://cdn.example.com/demo/image/v1/x.jpg')).toBeNull();
    expect(blobNameFromUrl('https://acct.blob.core.windows.net/other-container/a.jpg')).toBeNull();
    expect(blobNameFromUrl('not a url')).toBeNull();
    expect(blobNameFromUrl('')).toBeNull();
    expect(blobNameFromUrl(null)).toBeNull();
    expect(blobNameFromUrl(undefined)).toBeNull();
  });
});

describe('deleteFromAzure', () => {
  it('deletes by blob name', async () => {
    const { blobName } = await uploadBufferToAzure(file(), 'job_images');
    expect(store.has(blobName)).toBe(true);
    await deleteFromAzure(blobName);
    expect(store.has(blobName)).toBe(false);
  });

  it('deletes by full URL (the legacy Hero.image path)', async () => {
    const { url, blobName } = await uploadBufferToAzure(file(), 'hero');
    await deleteFromAzure(url);
    expect(store.has(blobName)).toBe(false);
  });

  it('is a safe no-op for empty input or a non-Azure URL', async () => {
    const { blobName } = await uploadBufferToAzure(file(), 'hero');
    await expect(deleteFromAzure(undefined)).resolves.toBeUndefined();
    await expect(deleteFromAzure('')).resolves.toBeUndefined();
    // A URL from some other host must not throw and must not touch our store.
    await deleteFromAzure('https://cdn.example.com/demo/image/v1/x.jpg');
    expect(store.has(blobName)).toBe(true);
  });
});

describe('downloadOwnBlob (server-side read for the chargeback pack)', () => {
  it('reads our own blob, and never another host, a missing blob or an oversized one', async () => {
    store.set('evidence/a.jpg', { data: Buffer.from('jpeg-bytes') });
    const own = 'https://acct.blob.core.windows.net/test-images/evidence/a.jpg';
    expect(String(await downloadOwnBlob(own))).toBe('jpeg-bytes');
    expect(await downloadOwnBlob(own, 4)).toBeNull(); // larger than maxBytes
    expect(await downloadOwnBlob('https://evil.example/test-images/evidence/a.jpg')).toBeNull();
    expect(
      await downloadOwnBlob('https://acct.blob.core.windows.net/other/evidence/a.jpg')
    ).toBeNull();
    expect(
      await downloadOwnBlob('https://acct.blob.core.windows.net/test-images/nope.jpg')
    ).toBeNull();
    expect(await downloadOwnBlob('not a url')).toBeNull();
  });
});
