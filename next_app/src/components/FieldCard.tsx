"use client";
import { realFieldCover } from "@joinup/shared/upload";
import type { KeyboardEvent } from "react";
import { useRouter } from "next/navigation";

// MUI
import CardContent from "@mui/material/CardContent";
import Typography from "@mui/material/Typography";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Chip from "@mui/material/Chip";

// Icons
import PlaceOutlinedIcon from "@mui/icons-material/PlaceOutlined";
import WbSunnyOutlinedIcon from "@mui/icons-material/WbSunnyOutlined";
import HomeWorkOutlinedIcon from "@mui/icons-material/HomeWorkOutlined";

import FavoriteButton from "@/components/FavoriteButton";
import { MotionCard, cardHoverProps } from "@/components/motion/MotionCard";
import { SPORT_IMAGES, SportType } from "@/utils/sports";
import SafeImage from "@/components/ui/SafeImage";
import SportCover from "@/components/ui/SportCover";

export type Field = {
  id: string;
  name: string;
  location: string;
  price: number;
  rating: number;
  image?: string | null;
  type: "open" | "closed";
  supportedSports?: string[];
  favoritesCount?: number;
};

const chipOverlaySx = {
  height: 24,
  maxWidth: "100%",
  fontSize: "0.72rem",
  fontWeight: 700,
  "& .MuiChip-label": {
    overflow: "hidden",
    textOverflow: "ellipsis",
    px: 1,
  },
  "& .MuiChip-icon": {
    marginInlineStart: "6px",
    marginInlineEnd: "-2px",
  },
} as const;

export default function FieldCard({ field }: { field: Field }) {
  const router = useRouter();
  const href = `/fields/${field.id}`;
  const primarySport = field.supportedSports?.find(
    (s): s is SportType => s in SPORT_IMAGES
  );
  const cover = realFieldCover(field.image);
  const hasPhoto = !!cover;
  const isFree = !field.price || field.price <= 0;
  const isOpen = field.type === "open";

  return (
    <MotionCard
      {...cardHoverProps}
      elevation={0}
      dir="rtl"
      onClick={() => router.push(href)}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          router.push(href);
        }
      }}
      role="link"
      tabIndex={0}
      sx={{
        display: "flex",
        flexDirection: "column",
        borderRadius: 2.5,
        overflow: "hidden",
        isolation: "isolate",
        border: "1px solid",
        borderColor: "rgba(148,163,184,0.16)",
        boxShadow: "inset 0 1px 0 0 rgba(255,255,255,0.06), 0 1px 3px rgba(15,23,42,0.06)",
        transition: "box-shadow 0.2s ease, border-color 0.2s ease",
        minWidth: 0,
        cursor: "pointer",
        WebkitTapHighlightColor: "transparent",
        "@media (hover: hover)": {
          "&:hover": {
            borderColor: "rgba(5,150,105,0.3)",
            boxShadow: "inset 0 1px 0 0 rgba(255,255,255,0.08), 0 18px 36px -8px rgba(5,150,105,0.28), 0 4px 12px rgba(15,23,42,0.08)",
          },
        },
      }}
    >
      <Box sx={{ position: "relative", overflow: "hidden", flexShrink: 0 }}>
        {hasPhoto ? (
          <SafeImage
            src={cover as string}
            alt={field.name}
            style={{ display: "block", width: "100%", height: 120, objectFit: "cover" }}
            // Dead/missing photo: same generated art as a field with no photo.
            fallback={<SportCover sport={primarySport} height={120} />}
          />
        ) : (
          // No uploaded photo: generated court art for the field's main sport instead of the
          // same stock photo on every card.
          <SportCover sport={primarySport} height={120} />
        )}
        {hasPhoto && (
          <Box
            sx={{
              position: "absolute",
              inset: 0,
              background: "linear-gradient(180deg, rgba(2,6,23,0.15) 0%, transparent 40%, rgba(2,6,23,0.55) 100%)",
              pointerEvents: "none",
            }}
          />
        )}

        <Box
          sx={{
            position: "absolute",
            inset: 0,
            p: 1.25,
            display: "flex",
            flexDirection: "column",
            justifyContent: "space-between",
            minWidth: 0,
            pointerEvents: "none",
            "& > *": { pointerEvents: "auto", minWidth: 0 },
          }}
        >
          <Stack direction="row" justifyContent="flex-end" sx={{ minWidth: 0 }}>
            <FavoriteButton fieldId={field.id} />
          </Stack>

          <Stack direction="row" spacing={0.75} flexWrap="wrap" useFlexGap sx={{ minWidth: 0 }}>
            <Chip
              size="small"
              icon={
                isOpen
                  ? <WbSunnyOutlinedIcon sx={{ fontSize: "14px !important", color: "#fff !important" }} />
                  : <HomeWorkOutlinedIcon sx={{ fontSize: "14px !important", color: "#fff !important" }} />
              }
              label={isOpen ? "מגרש פתוח" : "אולם סגור"}
              sx={{
                ...chipOverlaySx,
                color: "#fff",
                bgcolor: "rgba(255,255,255,0.14)",
                border: "1px solid rgba(255,255,255,0.22)",
                backdropFilter: "blur(8px)",
              }}
            />
            {/* A hall with no price on file is "unknown", not free: halls are rented by the hour. */}
            {(!isFree || isOpen) && (
              <Chip
                size="small"
                label={isFree ? "חינם" : `₪${field.price}/שעה`}
                sx={{
                  ...chipOverlaySx,
                  color: "#022c22",
                  bgcolor: "rgba(167,243,208,0.95)",
                }}
              />
            )}
          </Stack>
        </Box>
      </Box>

      <CardContent sx={{ p: 2, display: "flex", flexDirection: "column", gap: 1, minWidth: 0, "&:last-child": { pb: 2 } }}>
        <Box sx={{ minWidth: 0 }}>
          <Typography variant="h6" component="h3" fontWeight={800} sx={{ fontSize: "1.05rem", lineHeight: 1.3, letterSpacing: "-0.01em" }} noWrap>
            {field.name}
          </Typography>
          <Stack direction="row" spacing={0.5} alignItems="center" sx={{ mt: 0.25, color: "text.secondary", minWidth: 0 }}>
            <PlaceOutlinedIcon sx={{ fontSize: 15, flexShrink: 0 }} />
            <Typography variant="body2" sx={{ fontSize: "0.82rem" }} noWrap>
              {field.location}
            </Typography>
          </Stack>
        </Box>
      </CardContent>
    </MotionCard>
  );
}
