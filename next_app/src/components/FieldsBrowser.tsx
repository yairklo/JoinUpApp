"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth } from "@clerk/nextjs";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import TextField from "@mui/material/TextField";
import InputAdornment from "@mui/material/InputAdornment";
import Chip from "@mui/material/Chip";
import Typography from "@mui/material/Typography";
import { alpha } from "@mui/material/styles";
import SearchIcon from "@mui/icons-material/Search";
import AddRoundedIcon from "@mui/icons-material/AddRounded";

import FieldCard from "@/components/FieldCard";
import InfiniteScrollSentinel from "@/components/InfiniteScrollSentinel";
import SuggestFieldDialog from "@/components/SuggestFieldDialog";
import AddFieldCta from "@/components/AddFieldCta";
import { usePaginatedFields } from "@/hooks/usePaginatedFields";
import type { FieldListItem } from "@/services/api/fields";
import SportFilterBar from "@/components/SportFilterBar";
import type { SportFilter } from "@/utils/sports";

export default function FieldsBrowser({
  initialItems,
  initialTotal,
  initialHasMore,
}: {
  initialItems: FieldListItem[];
  initialTotal: number;
  initialHasMore: boolean;
}) {
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [sportFilter, setSportFilter] = useState<SportFilter>("ALL");
  const router = useRouter();
  const { isSignedIn } = useAuth();
  const [addFieldOpen, setAddFieldOpen] = useState(false);
  const [addFieldName, setAddFieldName] = useState("");

  // Adding a field only sends it for admin approval (no game is created). It needs an account,
  // so a signed-out visitor is sent to sign in and comes back to this page.
  const openAddField = (prefillName = "") => {
    if (!isSignedIn) {
      router.push("/sign-in?redirect_url=/fields");
      return;
    }
    setAddFieldName(prefillName);
    setAddFieldOpen(true);
  };

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 400);
    return () => clearTimeout(t);
  }, [search]);

  // Re-fetches from scratch whenever the search text or sport filter
  // changes, and only reuses the server-rendered first page when neither
  // filter is active — so the search box doesn't re-request page 1 on mount.
  const isDefaultView = !debouncedSearch && sportFilter === "ALL";
  const { fields, loading, loadingMore, hasMore, error, loadMore } = usePaginatedFields({
    q: debouncedSearch,
    sport: sportFilter,
    initialItems: isDefaultView ? initialItems : undefined,
    initialTotal: isDefaultView ? initialTotal : undefined,
    initialHasMore: isDefaultView ? initialHasMore : undefined,
  });

  return (
    <Box>
      <Box sx={{ mb: { xs: 2.5, md: 3 } }}>
        <Box display="flex" gap={1} alignItems="flex-start" sx={{ mb: 1.5 }}>
        <TextField
          fullWidth
          size="small"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="חיפוש לפי שם מגרש או מיקום..."
          slotProps={{ htmlInput: { "aria-label": "חיפוש מגרש לפי שם או מיקום" } }}
          InputProps={{
            startAdornment: (
              <InputAdornment position="start">
                <SearchIcon fontSize="small" color="action" />
              </InputAdornment>
            ),
            sx: { borderRadius: 3, bgcolor: "background.paper" },
          }}
        />
        <Button
          variant="contained"
          disableElevation
          startIcon={<AddRoundedIcon />}
          onClick={() => openAddField()}
          data-testid="add-field-button"
          sx={{ borderRadius: 3, fontWeight: 700, whiteSpace: "nowrap", flexShrink: 0, height: 40 }}
        >
          הוספת מגרש
        </Button>
        </Box>

        <SportFilterBar value={sportFilter} onChange={setSportFilter} />
      </Box>

      {error && (
        <Typography variant="body2" color="error" sx={{ mb: 2 }}>
          {error}
        </Typography>
      )}

      {!loading && fields.length === 0 ? (
        <Box
          sx={{
            textAlign: "center",
            py: 8,
            px: 2,
            borderRadius: 2.5,
            bgcolor: "action.hover",
          }}
        >
          <Typography variant="body1" color="text.secondary">
            {debouncedSearch || sportFilter !== "ALL"
              ? "לא נמצאו מגרשים התואמים לחיפוש. נסו מילות חיפוש אחרות או סננון שונה."
              : "לא נמצאו מגרשים כרגע. נסו שוב מאוחר יותר."}
          </Typography>
          <AddFieldCta onClick={() => openAddField(debouncedSearch.trim())} sx={{ mt: 2 }} />
        </Box>
      ) : (
        <>
          <Box
            sx={{
              display: "grid",
              gridTemplateColumns: {
                xs: "1fr",
                sm: "repeat(2, 1fr)",
                md: "repeat(3, 1fr)",
                lg: "repeat(4, 1fr)",
              },
              gap: 2.5,
              opacity: loading ? 0.6 : 1,
              transition: "opacity 150ms ease",
            }}
          >
            {fields.map((f) => (
              <FieldCard key={f.id} field={f} />
            ))}
          </Box>
          <InfiniteScrollSentinel hasMore={hasMore} loading={loadingMore} onVisible={loadMore} />
        </>
      )}

      <SuggestFieldDialog open={addFieldOpen} onClose={() => setAddFieldOpen(false)} initialName={addFieldName} />
    </Box>
  );
}
