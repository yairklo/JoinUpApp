"use client";
import { useState, useEffect } from "react";
import { useAuth, SignedIn, SignedOut, SignInButton } from "@clerk/nextjs";

// MUI Imports
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Typography from "@mui/material/Typography";
import Box from "@mui/material/Box";
import AddIcon from "@mui/icons-material/Add";
import LoginIcon from "@mui/icons-material/Login";
import Tooltip from "@mui/material/Tooltip";
import LockIcon from "@mui/icons-material/LockClock";

import { gamesApi } from "@/services/api/games";
import { mapJoinError } from "@/utils/apiError";
import {
  lotteryViewerCopy,
  guestJoinClosedLabel,
  guestRegistrationNotOpenMessage,
  isGuestRegistrationClosed,
} from "@joinup/shared/gameViewerCopy";

export default function JoinGameButton({
  gameId,
  onJoined,
  onRequestSent,
  registrationOpensAt,
  joinPolicy,
  viewerParticipationStatus,
  waitlistOfferPending,
  lotteryEnabled,
  lotteryPending,
  lotteryExecutedAt,
  lotteryAt,
  guestRegistrationOpensAt,
  viewerIsInsider,
  joinLabel,
}: {
  gameId: string;
  onJoined?: (updatedGame?: any) => void;
  onRequestSent?: (updatedGame?: any) => void;
  registrationOpensAt?: string | null;
  joinPolicy?: "INSTANT" | "REQUIRES_APPROVAL";
  viewerParticipationStatus?: "PENDING" | "CONFIRMED" | "WAITLISTED" | "REJECTED" | "NOT_SELECTED" | null;
  waitlistOfferPending?: boolean;
  lotteryEnabled?: boolean;
  lotteryPending?: boolean;
  lotteryExecutedAt?: string | null;
  lotteryAt?: string | null;
  guestRegistrationOpensAt?: string | null;
  /** false = guest. Undefined means the caller does not know, so the button stays enabled. */
  viewerIsInsider?: boolean;
  /** Overrides the default join label (not-selected rejoin: join vs waitlist). */
  joinLabel?: string | null;
}) {
  const { getToken } = useAuth();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Seed from server-provided status so a hard refresh doesn't forget an in-flight request.
  const [pending, setPending] = useState(viewerParticipationStatus === "PENDING" && !waitlistOfferPending);
  const [offerPending, setOfferPending] = useState(waitlistOfferPending);
  const [waitlisted, setWaitlisted] = useState(viewerParticipationStatus === "WAITLISTED" && !waitlistOfferPending);
  // A REQUIRES_APPROVAL rejection is terminal (server blocks re-requesting); an INSTANT game lets
  // a previously-rejected user join normally, so this only locks the button for the approval flow.
  const isRejectedTerminal = viewerParticipationStatus === "REJECTED" && joinPolicy === "REQUIRES_APPROVAL";
  const poolCopy = viewerParticipationStatus === "WAITLISTED"
    ? lotteryViewerCopy({
        lotteryEnabled: !!lotteryEnabled,
        lotteryPending: !!lotteryPending,
        lotteryExecutedAt,
        lotteryAt,
        viewerParticipationStatus: "WAITLISTED",
      })
    : null;

  useEffect(() => {
    const isOffer = !!waitlistOfferPending;
    setOfferPending(isOffer);
    
    // If it's PENDING and not an offer, the user is waiting for organizer approval.
    const isWaitingForApproval = viewerParticipationStatus === "PENDING" && !isOffer;
    setPending(isWaitingForApproval);
    
    setWaitlisted(viewerParticipationStatus === "WAITLISTED" && !isOffer);
  }, [viewerParticipationStatus, waitlistOfferPending, joinPolicy]);

  const now = new Date();
  const openDate = registrationOpensAt ? new Date(registrationOpensAt) : null;
  const isRegistrationClosed = openDate && now < openDate;
  const isGuestClosed = isGuestRegistrationClosed({ viewerIsInsider, guestRegistrationOpensAt, now });
  const guestClosedLabel = isGuestClosed ? guestJoinClosedLabel(guestRegistrationOpensAt) : "";

  async function join() {
    if (isRegistrationClosed || isGuestClosed || pending || viewerParticipationStatus === "CONFIRMED") return;
    setError(null);
    setLoading(true);
    try {
      const token = await getToken().catch(() => "");
      const body = await gamesApi.join(gameId, token || "");
      if (body.pending) {
        setPending(true);
        if (onRequestSent) onRequestSent(body);
        return;
      }

      if (onJoined) onJoined(body);
    } catch (e: unknown) {
      setError(mapJoinError(e));
    } finally {
      setLoading(false);
    }
  }

  async function confirmWaitlist(accept: boolean) {
    setError(null);
    setLoading(true);
    try {
      const token = await getToken().catch(() => "");
      const body = await gamesApi.confirmWaitlist(gameId, accept, token || "");
      if (onJoined) onJoined(body);
    } catch (e: unknown) {
      setError(mapJoinError(e));
    } finally {
      setLoading(false);
    }
  }

  async function leaveWaitlist() {
    setError(null);
    setLoading(true);
    try {
      const token = await getToken().catch(() => "");
      const body = await gamesApi.leave(gameId, token || "");
      if (onJoined) onJoined(body);
    } catch (e: unknown) {
      setError(mapJoinError(e));
    } finally {
      setLoading(false);
    }
  }

  // Formatting for Hebrew Tooltip
  let tooltipText = "";
  let dateStr = "";
  let timeStr = "";

  if (openDate) {
    dateStr = openDate.toLocaleDateString("he-IL", { day: 'numeric', month: 'numeric' });
    timeStr = openDate.toLocaleTimeString("he-IL", { hour: '2-digit', minute: '2-digit' });
    tooltipText = `ההרשמה נפתחת ב-${dateStr} בשעה ${timeStr}`;
  }

  return (
    <Box display="flex" flexDirection="column" alignItems="flex-end">
      <SignedOut>
        <SignInButton mode="modal">
          <Button variant="contained" color="primary" size="small" startIcon={<LoginIcon />} data-testid="join-sign-in">
            התחברות והצטרפות
          </Button>
        </SignInButton>
      </SignedOut>

      <SignedIn>
        {waitlistOfferPending ? (
          <Box display="flex" flexDirection="column" gap={1} alignItems="flex-end">
            <Typography variant="body2" color="warning.main" fontWeight="bold" align="right" sx={{ mb: 0.5 }}>
              התפנה מקום במשחק! המקום שמור לך. האם ברצונך להצטרף?
            </Typography>
            <Box display="flex" gap={1}>
              <Button
                onClick={() => confirmWaitlist(true)}
                disabled={loading}
                variant="contained"
                color="success"
                size="small"
              >
                אישור הצטרפות
              </Button>
              <Button
                onClick={() => confirmWaitlist(false)}
                disabled={loading}
                variant="contained"
                color="error"
                size="small"
              >
                ויתור
              </Button>
            </Box>
          </Box>
        ) : viewerParticipationStatus === "WAITLISTED" ? (
          poolCopy?.kind === "drawing" ? (
            <Typography variant="body2" color="text.secondary" fontWeight="bold" align="right" data-testid="lottery-drawing">
              {poolCopy.title}
            </Typography>
          ) : (
          <Box display="flex" flexDirection="column" gap={1} alignItems="flex-end">
            <Typography variant="body2" color="text.secondary" fontWeight="bold" align="right" sx={{ mb: 0.5 }}>
              {poolCopy ? poolCopy.title : "הרשמת כמחליף (ברשימת המתנה)"}
            </Typography>
            {poolCopy?.detail && (
              <Typography variant="caption" color="text.secondary" align="right">
                {poolCopy.detail}
              </Typography>
            )}
            <Button
              onClick={leaveWaitlist}
              disabled={loading}
              variant="outlined"
              color="error"
              size="small"
            >
              {poolCopy?.cancelLabel || "ביטול הרשמה כמחליף"}
            </Button>
          </Box>
          )
        ) : viewerParticipationStatus === "CONFIRMED" ? (
          <Button disabled variant="outlined" color="success" size="small" data-testid="join-confirmed">
            אתה בפנים
          </Button>
        ) : pending ? (
          <Button
            disabled
            variant="outlined"
            color="warning"
            size="small"
            data-testid="join-pending"
          >
            ממתין לאישור המארגן
          </Button>
        ) : isRejectedTerminal ? (
          <Button
            disabled
            variant="outlined"
            color="inherit"
            size="small"
          >
            הבקשה נדחתה
          </Button>
        ) : isRegistrationClosed ? (
          <Tooltip title={tooltipText} arrow placement="top">
            <span>
              <Button
                disabled
                variant="contained"
                color="inherit"
                size="small"
                startIcon={<LockIcon fontSize="small" />}
                sx={{
                  opacity: 0.8, // Slightly more opaque for readability
                  backgroundColor: 'action.disabledBackground',
                  color: 'text.primary', // Use primary text color for readability
                  fontWeight: 'bold'
                }}
              >
                {`נפתח ב-${dateStr} ${timeStr}`}
              </Button>
            </span>
          </Tooltip>
        ) : isGuestClosed ? (
          <Tooltip title={guestRegistrationNotOpenMessage(guestRegistrationOpensAt)} arrow placement="top">
            <span>
              <Button
                disabled
                variant="contained"
                color="inherit"
                size="small"
                startIcon={<LockIcon fontSize="small" />}
                data-testid="join-guest-closed"
                sx={{
                  opacity: 0.8,
                  backgroundColor: 'action.disabledBackground',
                  color: 'text.primary',
                  fontWeight: 'bold'
                }}
              >
                {guestClosedLabel}
              </Button>
            </span>
          </Tooltip>
        ) : (
          <Button
            onClick={join}
            disabled={loading}
            variant="contained"
            color="primary"
            size="small"
            data-testid="join-game"
            startIcon={loading ? <CircularProgress size={20} color="inherit" /> : <AddIcon />}
            sx={{
              backgroundImage: (t) => `linear-gradient(135deg, ${t.palette.primary.main} 0%, ${t.palette.primary.dark} 100%)`,
              boxShadow: (t) => `0 4px 16px ${t.palette.mode === "dark" ? "rgba(52,211,153,0.35)" : "rgba(5,150,105,0.35)"}`,
              "&:hover": {
                boxShadow: (t) => `0 6px 22px ${t.palette.mode === "dark" ? "rgba(52,211,153,0.5)" : "rgba(5,150,105,0.5)"}`,
              },
            }}
          >
            {loading ? "מצטרף..." : joinLabel || (joinPolicy === "REQUIRES_APPROVAL" ? "בקשת הצטרפות" : "הצטרפות למשחק")}
          </Button>
        )}

        {error && (
          <Typography variant="caption" color="error" sx={{ mt: 0.5 }}>
            {error === "Registration is not yet open" ? "ההרשמה טרם נפתחה" : error}
          </Typography>
        )}
      </SignedIn>
    </Box>
  );
}