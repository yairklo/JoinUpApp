// Shared pieces of the field photo gallery, used by routes/fieldPhotos.js and by the legacy
// admin image endpoints in routes/fields.js. Every function takes the Prisma client to use, so
// callers inside a transaction pass `tx` and stay inside it.

const { safeUpsertUserFromAuth } = require('./userSync');

const DAY_MS = 24 * 60 * 60 * 1000;

const APPROVED_ORDER = [{ sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }];

/** The public shape of a photo. Never includes who uploaded it. */
function photoForClient(p) {
  const base = { id: p.id, url: p.url, status: p.status, sortOrder: p.sortOrder, createdAt: p.createdAt };
  return p.hidden === true ? { ...base, hidden: true } : base;
}

/**
 * A published photo is hidden from public lists once this many distinct users have an unresolved
 * report on it. Derived from the report rows (no stored flag): an admin "restores" it by
 * resolving the reports, which drops the count back to zero.
 */
const AUTO_HIDE_REPORT_THRESHOLD = 3;

/** Which of these photos currently has enough open reports to be hidden. */
async function hiddenPhotoIds(db, photoIds) {
  if (!photoIds.length) return new Set();
  const rows = await db.fieldPhotoReport.groupBy({
    by: ['photoId'],
    where: { photoId: { in: photoIds }, resolvedAt: null },
    _count: { _all: true },
    having: { photoId: { _count: { gte: AUTO_HIDE_REPORT_THRESHOLD } } },
  });
  return new Set(rows.map((r) => r.photoId));
}

/**
 * The field's approved photos in display order. Auto-hidden ones are left out unless
 * `includeHidden` (admins, and anything that must see the full set, e.g. reordering). With
 * `includeHidden` every photo carries `hidden`.
 */
async function approvedPhotos(db, fieldId, { includeHidden = false } = {}) {
  const all = await db.fieldPhoto.findMany({ where: { fieldId, status: 'APPROVED' }, orderBy: APPROVED_ORDER });
  const hidden = await hiddenPhotoIds(db, all.map((p) => p.id));
  if (includeHidden) return all.map((p) => ({ ...p, hidden: hidden.has(p.id) }));
  return all.filter((p) => !hidden.has(p.id));
}

/**
 * Removes the URLs of auto-hidden photos from each field's legacy `photos` array (kept by the old
 * admin upload path alongside the FieldPhoto gallery). Public field endpoints return that array
 * as-is, so without this a hidden photo would still be reachable through it. Fields whose array
 * is empty cost nothing; the rest cost two queries for the whole batch.
 */
async function stripHiddenPhotoUrls(db, fields) {
  const withPhotos = fields.filter((f) => Array.isArray(f.photos) && f.photos.length);
  if (!withPhotos.length) return fields;
  const rows = await db.fieldPhoto.findMany({
    where: {
      status: 'APPROVED',
      fieldId: { in: withPhotos.map((f) => f.id) },
      url: { in: [...new Set(withPhotos.flatMap((f) => f.photos))] },
    },
    select: { id: true, fieldId: true, url: true },
  });
  if (!rows.length) return fields;
  const hiddenIds = await hiddenPhotoIds(db, rows.map((r) => r.id));
  if (!hiddenIds.size) return fields;
  const hidden = new Set(rows.filter((r) => hiddenIds.has(r.id)).map((r) => `${r.fieldId}|${r.url}`));
  return fields.map((f) => (Array.isArray(f.photos) && f.photos.some((u) => hidden.has(`${f.id}|${u}`))
    ? { ...f, photos: f.photos.filter((u) => !hidden.has(`${f.id}|${u}`)) }
    : f));
}

/**
 * stripHiddenPhotoUrls for a Field embedded in other rows (a game's `field`, a favorite's
 * `field`). Returns copies whose `field.photos` has the auto-hidden URLs removed; rows without a
 * field, or whose field has no legacy photos, come back unchanged at no query cost. Accepts one
 * row or an array and returns the same shape.
 */
async function stripHiddenPhotoUrlsFromEmbeddedFields(db, rows) {
  const single = !Array.isArray(rows);
  const list = single ? [rows] : rows;
  const fields = list.map((r) => (r && r.field) || null).filter(Boolean);
  if (!fields.length) return rows;
  const visible = await stripHiddenPhotoUrls(db, fields);
  if (visible === fields) return rows;
  const byField = new Map(fields.map((f, i) => [f, visible[i]]));
  const out = list.map((r) => (r && r.field && byField.get(r.field) !== r.field ? { ...r, field: byField.get(r.field) } : r));
  return single ? out[0] : out;
}

/** The sortOrder that places a newly approved photo last. */
async function nextSortOrder(db, fieldId) {
  const last = await db.fieldPhoto.findFirst({
    where: { fieldId, status: 'APPROVED' },
    orderBy: { sortOrder: 'desc' },
    select: { sortOrder: true },
  });
  return last ? last.sortOrder + 1 : 0;
}

/**
 * Keeps Field.image equal to the first approved photo (null when there is none), so everything
 * that reads the single cover -- field cards, map previews, game payloads -- needs no change.
 * Call after anything that changes which approved photo is first.
 */
async function syncFieldCover(db, fieldId, { keepLegacyCover = false } = {}) {
  // The cover is the first photo the public can see, so an auto-hidden photo never stays the cover.
  const [first] = await approvedPhotos(db, fieldId);
  const image = first ? first.url : null;
  if (!first && keepLegacyCover) {
    // Nothing public to point at. Only clear a cover that IS one of this field's gallery photos
    // (one just auto-hidden or restored); a legacy cover that was never a FieldPhoto row stays.
    // Only the report paths ask for this: a deleted photo's cover must still clear.
    const current = await db.field.findUnique({ where: { id: fieldId }, select: { image: true } });
    if (current && current.image) {
      const isGalleryPhoto = await db.fieldPhoto.findFirst({ where: { fieldId, url: current.image }, select: { id: true } });
      if (!isGalleryPhoto) return current.image;
    }
  }
  await db.field.update({ where: { id: fieldId }, data: { image } });
  return image;
}

/**
 * Makes sure the signed-in account has its row in our User table (the photo and report tables
 * reference it) and returns it. Safe to call from parallel requests: when an account has no row
 * yet, simultaneous requests all try to create it and the losers fail with a unique violation on
 * the id. By then the row exists, so the same call succeeds the second time.
 */
async function ensureLocalUser(db, authUser) {
  try {
    return await safeUpsertUserFromAuth(db, authUser);
  } catch (error) {
    if (error?.code === 'P2002') return safeUpsertUserFromAuth(db, authUser);
    throw error;
  }
}

// The limits are "count, then insert", which two parallel requests can both pass (each reads 4
// pending, each inserts a fifth). Taking a row lock inside the transaction before counting makes
// them queue instead, as lockGameRow does for rosters. NO KEY UPDATE conflicts with itself (what
// serialises) but not with the key-share locks a foreign-key check takes, so unrelated writes that
// merely reference the row are never blocked.

/** Serialises one user's pending / daily limit checks. Call first inside the transaction. */
async function lockUserForPhotos(tx, userId) {
  await tx.$queryRaw`SELECT "id" FROM "User" WHERE "id" = ${userId} FOR NO KEY UPDATE`;
}

/** Serialises changes to one field's set of approved photos (the cap, and the next sortOrder). */
async function lockFieldForPhotos(tx, fieldId) {
  await tx.$queryRaw`SELECT "id" FROM "Field" WHERE "id" = ${fieldId} FOR NO KEY UPDATE`;
}

/** The four counts computeFieldPhotoAllowance needs for one user and one field. */
async function allowanceCounts(db, fieldId, userId, now = Date.now()) {
  const [approvedCountForField, userPendingForField, userPendingTotal, userUploadsLast24h] = await Promise.all([
    db.fieldPhoto.count({ where: { fieldId, status: 'APPROVED' } }),
    db.fieldPhoto.count({ where: { fieldId, uploadedById: userId, status: 'PENDING' } }),
    db.fieldPhoto.count({ where: { uploadedById: userId, status: 'PENDING' } }),
    // Every status counts, rejected included: getting photos rejected must not refill the day.
    db.fieldPhoto.count({ where: { uploadedById: userId, createdAt: { gte: new Date(now - DAY_MS) } } }),
  ]);
  return { approvedCountForField, userPendingForField, userPendingTotal, userUploadsLast24h };
}

module.exports = {
  AUTO_HIDE_REPORT_THRESHOLD,
  stripHiddenPhotoUrls,
  stripHiddenPhotoUrlsFromEmbeddedFields,
  hiddenPhotoIds,
  photoForClient,
  approvedPhotos,
  nextSortOrder,
  syncFieldCover,
  allowanceCounts,
  ensureLocalUser,
  lockUserForPhotos,
  lockFieldForPhotos,
};
