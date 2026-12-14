#!/usr/bin/env node
/**
 * Strips EXIF / GPS / XMP / IPTC from field photos that were stored BEFORE uploads were sanitized.
 *
 * Covers every reference to a managed Cloudinary photo in Field.image, Field.photos[] and
 * FieldPhoto.url. Each distinct URL is downloaded, checked for private metadata, and -- only if it
 * has any -- re-encoded through the same sanitizer the upload path uses (utils/sanitizeImage.js),
 * stored as a NEW Cloudinary asset, every reference is switched to the new URL in one transaction,
 * and only then is the old asset destroyed and CDN-invalidated. (Re-uploading over the same
 * public_id would not do: the old versioned URL would keep serving the original bytes.)
 *
 * Idempotent: a photo that carries no metadata is left alone, so a re-run only touches what is
 * left. A crash between "references switched" and "old asset destroyed" leaves an orphan; the old
 * URLs are logged so it can be deleted by hand, and no reference points at it any more.
 *
 * DEV ONLY. It reuses the dev-seed guard: refuses a prod-looking database, a live Clerk key, the
 * production API host, or a remote DB without the joinup_dev_seed_marker row. Dry run by default.
 *
 * Usage (from server/), env exported as for the dev seed (see docs/dev-seed.md), plus
 * CLOUDINARY_URL of the DEV Cloudinary cloud:
 *   node scripts/sanitizeLegacyFieldPhotos.js                       # dry run, changes nothing
 *   node scripts/sanitizeLegacyFieldPhotos.js --apply --yes-host=<canonical db host>
 */
const MAX_DOWNLOAD_BYTES = 15 * 1024 * 1024;

async function hasPrivateMetadata(buffer, sharp) {
  const meta = await sharp(buffer, { failOn: 'error' }).metadata();
  return Boolean(meta.exif || meta.xmp || meta.iptc || meta.tifftagPhotoshop);
}

/**
 * Core, with every side effect injected so it can be tested without a database or Cloudinary.
 * @param {object} deps
 * @param {{ imageUrls: () => Promise<string[]>, replaceUrl: (from: string, to: string) => Promise<void> }} deps.store
 * @param {(url: string) => boolean} deps.isManaged  our own Cloudinary file?
 * @param {(url: string) => Promise<Buffer>} deps.fetchBytes
 * @param {(buffer: Buffer) => Promise<string>} deps.saveBytes  returns the new URL
 * @param {(url: string) => Promise<boolean>} deps.destroy
 * @param {(buffer: Buffer) => Promise<{ buffer: Buffer }>} deps.sanitize
 * @param {boolean} deps.apply
 */
async function sanitizeLegacyPhotos(deps) {
  const { store, isManaged, fetchBytes, saveBytes, destroy, sanitize, apply, log = () => {}, sharp = require('sharp') } = deps;
  const stats = { urls: 0, external: 0, clean: 0, needsCleaning: 0, rewritten: 0, failed: 0, oldNotDeleted: 0 };
  const urls = [...new Set(await store.imageUrls())];
  stats.urls = urls.length;

  for (const url of urls) {
    if (!isManaged(url)) { stats.external += 1; continue; }
    try {
      const bytes = await fetchBytes(url);
      if (!(await hasPrivateMetadata(bytes, sharp))) { stats.clean += 1; continue; }
      stats.needsCleaning += 1;
      if (!apply) { log(`would clean ${url}`); continue; }

      const { buffer } = await sanitize(bytes);
      const next = await saveBytes(buffer);
      await store.replaceUrl(url, next);
      stats.rewritten += 1;
      log(`cleaned ${url} -> ${next}`);
      try {
        if (!(await destroy(url))) throw new Error('destroy returned false');
      } catch (err) {
        stats.oldNotDeleted += 1;
        log(`!! references moved but the OLD file is still online, delete it by hand: ${url} (${err.message})`);
      }
    } catch (err) {
      stats.failed += 1;
      log(`!! FAILED, left untouched (may still carry metadata): ${url} (${err.message})`);
    }
  }
  return stats;
}

/** Prisma-backed store over Field.image, Field.photos[] and FieldPhoto.url. */
function prismaStore(prisma) {
  return {
    async imageUrls() {
      const [fields, photos] = await Promise.all([
        prisma.field.findMany({ select: { image: true, photos: true } }),
        prisma.fieldPhoto.findMany({ select: { url: true } }),
      ]);
      const out = [];
      for (const f of fields) {
        if (f.image) out.push(f.image);
        out.push(...(f.photos || []));
      }
      out.push(...photos.map((p) => p.url));
      return out.filter(Boolean);
    },
    async replaceUrl(from, to) {
      await prisma.$transaction(async (tx) => {
        await tx.field.updateMany({ where: { image: from }, data: { image: to } });
        const withArray = await tx.field.findMany({ where: { photos: { has: from } }, select: { id: true, photos: true } });
        for (const f of withArray) {
          await tx.field.update({ where: { id: f.id }, data: { photos: { set: f.photos.map((u) => (u === from ? to : u)) } } });
        }
        await tx.fieldPhoto.updateMany({ where: { url: from }, data: { url: to } });
      });
    },
  };
}

async function fetchBytes(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const declared = Number(res.headers.get('content-length') || 0);
  if (declared > MAX_DOWNLOAD_BYTES) throw new Error('file too large to download');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_DOWNLOAD_BYTES) throw new Error('file too large to download');
  return buf;
}

async function main() {
  const args = process.argv.slice(2);
  const apply = args.includes('--apply');
  const yesHost = (args.find((a) => a.startsWith('--yes-host=')) || '').slice('--yes-host='.length);
  if (process.env.NODE_ENV === 'test') throw new Error('refusing to run with NODE_ENV=test');

  const { assertSafeToSeed, assertDevDatabaseMarker, canonicalDatabaseHost } = require('./seedDevGuard');
  assertSafeToSeed(process.env);

  const { prisma } = require('../lib/prisma');
  await assertDevDatabaseMarker(process.env, (sql, params) => prisma.$queryRawUnsafe(sql, ...params));
  const host = canonicalDatabaseHost(process.env.DATABASE_URL);
  console.log(`database host: ${host}`);
  if (apply && yesHost !== host) throw new Error(`--apply needs --yes-host=${host}`);

  const upload = require('../middleware/upload');
  const { stripImageMetadata } = require('../utils/sanitizeImage');
  const stats = await sanitizeLegacyPhotos({
    store: prismaStore(prisma),
    isManaged: (u) => u.includes('res.cloudinary.com/') && upload.isManagedUploadUrl(u),
    fetchBytes,
    sanitize: stripImageMetadata,
    saveBytes: (buf) => upload.uploadImageBuffer('fields', buf),
    destroy: upload.destroyManagedCloudinaryImage,
    apply,
    log: (m) => console.log(m),
  });
  console.log(apply ? 'APPLIED' : 'DRY RUN (pass --apply --yes-host=<host> to change anything)', stats);
  await prisma.$disconnect();
  if (stats.failed || stats.oldNotDeleted) process.exitCode = 2;
}

module.exports = { sanitizeLegacyPhotos, prismaStore, hasPrivateMetadata };

if (require.main === module) {
  main().catch((err) => { console.error(err.message || err); process.exit(1); });
}
