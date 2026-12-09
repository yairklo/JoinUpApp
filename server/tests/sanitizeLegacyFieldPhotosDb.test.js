const { prisma } = require('../services/gameService');
const { prismaStore } = require('../scripts/sanitizeLegacyFieldPhotos');

jest.setTimeout(30000);

describe('sanitizeLegacyFieldPhotos prismaStore (real database)', () => {
  let fieldId;
  const OLD = 'https://res.cloudinary.com/x/image/upload/v1/joinup/fields/legacy-old.jpg';
  const KEEP = 'https://res.cloudinary.com/x/image/upload/v1/joinup/fields/legacy-keep.jpg';
  const NEW = 'https://res.cloudinary.com/x/image/upload/v2/joinup/fields/legacy-new.jpg';

  beforeAll(async () => {
    const f = await prisma.field.create({
      data: { name: 'LegacySanitizeDb', location: 'x', type: 'OPEN', image: OLD, photos: [KEEP, OLD] },
    });
    fieldId = f.id;
    await prisma.fieldPhoto.create({ data: { fieldId, url: OLD, status: 'APPROVED', sortOrder: 0 } });
  });
  afterAll(async () => {
    await prisma.field.delete({ where: { id: fieldId } }).catch(() => {});
  });

  test('replaceUrl switches Field.image, Field.photos[] and FieldPhoto.url, and only that url', async () => {
    const store = prismaStore(prisma);
    expect(await store.imageUrls()).toEqual(expect.arrayContaining([OLD, KEEP]));
    await store.replaceUrl(OLD, NEW);
    const f = await prisma.field.findUnique({ where: { id: fieldId } });
    expect(f.image).toBe(NEW);
    expect(f.photos).toEqual([KEEP, NEW]);
    const photos = await prisma.fieldPhoto.findMany({ where: { fieldId } });
    expect(photos.map((p) => p.url)).toEqual([NEW]);
  });
});
