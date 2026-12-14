const sharp = require('sharp');
const { sanitizeLegacyPhotos } = require('./sanitizeLegacyFieldPhotos');
const { stripImageMetadata } = require('../utils/sanitizeImage');

const EXIF = { IFD0: { Make: 'LeakyCam' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '32/1 5/1 7/1', GPSLongitudeRef: 'E', GPSLongitude: '34/1 46/1 54/1' } };
const img = () => sharp({ create: { width: 20, height: 20, channels: 3, background: '#369' } });

function harness(files) {
  const bytes = new Map(Object.entries(files));
  const refs = { urls: Object.keys(files) };
  const destroyed = [];
  let n = 0;
  return {
    refs, destroyed, bytes,
    deps: (over = {}) => ({
      store: { imageUrls: async () => refs.urls, replaceUrl: async (f, t) => { refs.urls = refs.urls.map((u) => (u === f ? t : u)); } },
      isManaged: (u) => u.startsWith('https://res.cloudinary.com/'),
      fetchBytes: async (u) => bytes.get(u),
      saveBytes: async (b) => { const u = `https://res.cloudinary.com/x/image/upload/new${n += 1}.jpg`; bytes.set(u, b); return u; },
      destroy: async (u) => { destroyed.push(u); return true; },
      sanitize: stripImageMetadata,
      apply: true,
      ...over,
    }),
  };
}

describe('sanitizeLegacyPhotos', () => {
  test('re-encodes photos with GPS, leaves clean and external ones, and is idempotent', async () => {
    const dirty = await img().jpeg().withExif(EXIF).toBuffer();
    const clean = await img().jpeg().toBuffer();
    const h = harness({
      'https://res.cloudinary.com/x/image/upload/dirty.jpg': dirty,
      'https://res.cloudinary.com/x/image/upload/clean.jpg': clean,
      'https://example.com/other.jpg': dirty,
    });
    const first = await sanitizeLegacyPhotos(h.deps());
    expect(first).toMatchObject({ urls: 3, external: 1, clean: 1, rewritten: 1, failed: 0 });
    expect(h.destroyed).toEqual(['https://res.cloudinary.com/x/image/upload/dirty.jpg']);
    const cleaned = h.refs.urls.find((u) => u.includes('/new1'));
    expect(cleaned).toBeTruthy();
    const meta = await sharp(h.bytes.get(cleaned)).metadata();
    expect(meta.exif).toBeUndefined();
    expect(h.bytes.get(cleaned).includes(Buffer.from('LeakyCam'))).toBe(false);

    const second = await sanitizeLegacyPhotos(h.deps());
    expect(second).toMatchObject({ rewritten: 0, needsCleaning: 0, clean: 2, external: 1 });
    expect(h.destroyed).toHaveLength(1);
  });

  test('dry run changes nothing', async () => {
    const dirty = await img().jpeg().withExif(EXIF).toBuffer();
    const h = harness({ 'https://res.cloudinary.com/x/image/upload/d.jpg': dirty });
    const stats = await sanitizeLegacyPhotos(h.deps({ apply: false }));
    expect(stats).toMatchObject({ needsCleaning: 1, rewritten: 0 });
    expect(h.refs.urls).toEqual(['https://res.cloudinary.com/x/image/upload/d.jpg']);
    expect(h.destroyed).toEqual([]);
  });

  test('a failure leaves the reference and the old file alone and is reported', async () => {
    const dirty = await img().jpeg().withExif(EXIF).toBuffer();
    const h = harness({ 'https://res.cloudinary.com/x/image/upload/d.jpg': dirty });
    const stats = await sanitizeLegacyPhotos(h.deps({ saveBytes: async () => { throw new Error('boom'); } }));
    expect(stats.failed).toBe(1);
    expect(h.refs.urls).toEqual(['https://res.cloudinary.com/x/image/upload/d.jpg']);
    expect(h.destroyed).toEqual([]);
  });

  test('a failed delete of the old file is surfaced, not swallowed', async () => {
    const dirty = await img().jpeg().withExif(EXIF).toBuffer();
    const h = harness({ 'https://res.cloudinary.com/x/image/upload/d.jpg': dirty });
    const logs = [];
    const stats = await sanitizeLegacyPhotos(h.deps({ destroy: async () => false, log: (m) => logs.push(m) }));
    expect(stats).toMatchObject({ rewritten: 1, oldNotDeleted: 1 });
    expect(logs.join('\n')).toMatch(/delete it by hand/);
  });
});
