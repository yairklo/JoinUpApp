import type { Metadata } from "next";
import { formatHebrewWhen } from "@joinup/shared/gameViewerCopy";
import { realFieldCover } from "@joinup/shared/upload";
import { SPORT_MAPPING } from "@/utils/sports";

export type ShareableGame = {
  id: string;
  title?: string | null;
  sport?: string;
  start: string;
  fieldName?: string;
  fieldLocation?: string;
  currentPlayers?: number;
  maxPlayers?: number;
  price?: number | null;
  status?: string;
  imageUrl?: string | null;
  seriesImageUrl?: string | null;
  fieldImage?: string | null;
};

const DEFAULT_IMAGE = "/icons/web-app-manifest-512x512.png";

function spotsText(game: ShareableGame): string | null {
  if (game.status === "CANCELLED") return "המשחק בוטל";
  if (typeof game.maxPlayers !== "number" || typeof game.currentPlayers !== "number") return null;
  const left = game.maxPlayers - game.currentPlayers;
  if (left <= 0) return "המשחק מלא";
  return left === 1 ? "נשאר מקום אחד" : `נשארו ${left} מקומות`;
}

/**
 * Title, text and image for the preview card a shared game link gets in WhatsApp and the like.
 * Previews are cached and shown to anyone who has the link. The bots that build them are signed out,
 * so the API gives them the guest view; do not add viewer-specific fields here all the same.
 */
export function gameShareMetadata(game: ShareableGame): Metadata {
  const sport = game.sport ? SPORT_MAPPING[game.sport] : undefined;
  const name = game.title || [sport, game.fieldName].filter(Boolean).join(" · ") || "משחק";
  const when = formatHebrewWhen(game.start);
  const title = when ? `${name} | ${when}` : name;
  const description = [
    spotsText(game),
    game.fieldLocation || game.fieldName,
    typeof game.price === "number" && game.price > 0 ? `₪${game.price} במגרש` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const cover = game.imageUrl || game.seriesImageUrl || realFieldCover(game.fieldImage);
  const image = cover || DEFAULT_IMAGE;
  const url = `/games/${game.id}`;

  return {
    title: `${title} | JoinUp`,
    description,
    alternates: { canonical: url },
    openGraph: { type: "website", siteName: "JoinUp", locale: "he_IL", url, title, description, images: [image] },
    twitter: { card: cover ? "summary_large_image" : "summary", title, description, images: [image] },
  };
}
