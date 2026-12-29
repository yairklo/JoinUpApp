import { gameShareMetadata } from "./gameShareMetadata";

const game = {
  id: "g1", sport: "SOCCER", start: "2026-07-10T17:00:00.000Z", fieldName: "גן סאקר",
  fieldLocation: "ירושלים", currentPlayers: 8, maxPlayers: 10, price: 25, status: "OPEN",
};

test("a shared game shows what, when, where and how many places are left", () => {
  const meta = gameShareMetadata(game);
  expect(meta.title).toBe("כדורגל · גן סאקר | 10/07/2026 בשעה 20:00 | JoinUp");
  expect(meta.description).toBe("נשארו 2 מקומות · ירושלים · ₪25 במגרש");
  expect(meta.openGraph).toMatchObject({ url: "/games/g1", images: ["/icons/web-app-manifest-512x512.png"] });
  expect(meta.twitter).toMatchObject({ card: "summary" });
});

test("full, last-place and cancelled games say so", () => {
  expect(gameShareMetadata({ ...game, currentPlayers: 10 }).description).toMatch(/^המשחק מלא/);
  expect(gameShareMetadata({ ...game, currentPlayers: 9 }).description).toMatch(/^נשאר מקום אחד/);
  expect(gameShareMetadata({ ...game, status: "CANCELLED" }).description).toMatch(/^המשחק בוטל/);
});

test("the game's own title and photo win", () => {
  const meta = gameShareMetadata({ ...game, title: "שישי בפארק", imageUrl: "https://img/x.jpg", fieldImage: "https://img/y.jpg" });
  expect(meta.title).toMatch(/^שישי בפארק \|/);
  expect(meta.twitter).toMatchObject({ card: "summary_large_image", images: ["https://img/x.jpg"] });
});
