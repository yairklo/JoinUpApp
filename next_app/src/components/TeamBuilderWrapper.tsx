"use client";

import { useState } from "react";
import Box from "@mui/material/Box";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";
import Alert from "@mui/material/Alert";
import AccessTimeIcon from "@mui/icons-material/AccessTime";
import GroupsIcon from "@mui/icons-material/Groups";
import SportsEsportsIcon from "@mui/icons-material/SportsEsports";
import Card from "@mui/material/Card";
import CardContent from "@mui/material/CardContent";
import List from "@mui/material/List";
import ListItemButton from "@mui/material/ListItemButton";
import ListItemAvatar from "@mui/material/ListItemAvatar";
import ListItemText from "@mui/material/ListItemText";
import Chip from "@mui/material/Chip";
import Avatar from "@/components/Avatar";
import { alpha } from "@mui/material/styles";
import Link from "next/link";
import CircularProgress from "@mui/material/CircularProgress";
import { useAuth } from "@clerk/nextjs";
import { useRouter } from "next/navigation";

import GameParticipantsList from "@/components/GameParticipantsList";
import TeamBuilderDialog, { Team } from "@/components/TeamBuilderDialog";
import { normalizeName } from "@/utils/normalizeName";
import { formatHebrewWhen } from "@joinup/shared/gameViewerCopy";

type Participant = { id: string; name: string | null; avatar?: string | null };
type Manager = { id: string; name?: string; avatar?: string; role?: string };

const API_BASE = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3005";

interface WrapperProps {
  gameId: string;
  participants: Participant[];
  organizerId: string;
  initialManagers: Manager[];
  maxPlayers: number;
  /** Finished game: roster only, no empty slots / invite box. */
  finished?: boolean;
  /** Server count; the roster itself can be shorter (hidden for outsiders / minors for guests). */
  confirmedCount?: number;
  currentUserId: string;
  initialTeams?: Team[];
  lotteryData?: {
    enabled: boolean;
    pending: boolean;
    overbooked: boolean;
    at: string | null;
    /** null when the server says the draw has not run. Omit when the payload has no field. */
    executedAt?: string | null;
    signups: number;
  };
  waitlistParticipants?: Participant[];
  pickSessionStatus?: string | null;
}

export default function TeamBuilderWrapper({
  gameId,
  participants,
  organizerId,
  initialManagers,
  maxPlayers,
  finished = false,
  confirmedCount,
  currentUserId,
  initialTeams = [],
  lotteryData,
  waitlistParticipants = [],
  pickSessionStatus,
}: WrapperProps) {
  const { getToken } = useAuth();
  const router = useRouter();

  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  const drawInProgress = !!lotteryData?.enabled
    && lotteryData.executedAt === null
    && !!lotteryData.at
    && lotteryData.pending === false;
  const drawWhen = lotteryData?.at ? formatHebrewWhen(lotteryData.at) : null;

  const isOrganizer = currentUserId === organizerId;
  const isManager = initialManagers.some((m) => m.id === currentUserId && (m.role === 'MANAGER' || m.role === 'MODERATOR'));
  const canManage = isOrganizer || isManager;

  const handleSaveTeams = async (teams: Team[]) => {
    setSaving(true);
    try {
      const token = await getToken();
      const res = await fetch(`${API_BASE}/api/games/${gameId}/teams`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ teams }),
      });

      if (!res.ok) {
        throw new Error("שמירת הקבוצות נכשלה");
      }

      router.refresh();
      setIsDialogOpen(false);
    } finally {
      setSaving(false);
    }
    // Errors propagate: TeamBuilderDialog stays open with the assignments intact and shows a retry.
  };

  return (
    <>
      {canManage && (
        <Box mb={2} sx={(t) => ({ p: 1.5, borderRadius: 2.5, bgcolor: alpha(t.palette.primary.main, 0.06), border: "1px solid", borderColor: alpha(t.palette.primary.main, 0.14) })}>
          <Box display="flex" justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={1}>
            <Typography variant="subtitle1" fontWeight={800} color="primary.main">
              ניהול קבוצות
            </Typography>
            <Box display="flex" gap={1} flexWrap="wrap">
              {/* Primary path: the full live screen where managers/captains pick players. */}
              <Button
                component={Link}
                href={`/games/${gameId}/team-management`}
                variant="contained"
                startIcon={<SportsEsportsIcon />}
                size="small"
                disableElevation
                sx={{ borderRadius: 999, textTransform: "none", fontWeight: 800, px: 2 }}
              >
                ניהול קבוצות חי
              </Button>
              {/* Secondary path: a quick manual editor for a simple game with no live draft. */}
              <Button
                variant="outlined"
                color="inherit"
                startIcon={saving ? <CircularProgress size={20} color="inherit" /> : <GroupsIcon />}
                onClick={() => {
                  // MUI hides the rest of the page (aria-hidden) when the dialog opens; drop focus from
                  // the trigger first so a hidden element never retains focus.
                  (document.activeElement as HTMLElement | null)?.blur?.();
                  setIsDialogOpen(true);
                }}
                size="small"
                disabled={saving}
                sx={{ borderRadius: 999, textTransform: "none", fontWeight: 800, px: 2, bgcolor: "background.paper" }}
              >
                {saving ? "שומר..." : "עריכה ידנית מהירה"}
              </Button>
            </Box>
          </Box>
          <Typography variant="caption" color="text.secondary" display="block" mt={0.5}>
            מסך חי לבחירת שחקנים עם הקפטנים, או שיבוץ ידני מהיר כאן במקום.
          </Typography>
        </Box>
      )}

      {canManage && pickSessionStatus && pickSessionStatus !== "IDLE" && (
        <Alert severity="info" sx={{ mb: 2, borderRadius: 3 }}>
          סטטוס בחירה: <strong>{
            ({
              IDLE: "ממתין",
              DRAW_SCHEDULED: "הגרלה מתוזמנת",
              ORDER_SET: "סדר נקבע",
              PICKING: "בחירה פעילה",
              COMPLETED: "הושלם",
            } as Record<string, string>)[pickSessionStatus] || pickSessionStatus
          }</strong>
          {" — "}
          <Link href={`/games/${gameId}/team-management`}>פתח מסך חי</Link>
        </Alert>
      )}

      {canManage && (
        <TeamBuilderDialog
          open={isDialogOpen}
          onClose={() => setIsDialogOpen(false)}
          participants={participants}
          initialTeams={initialTeams}
          onSave={handleSaveTeams}
        />
      )}

      {lotteryData?.enabled && lotteryData.pending && lotteryData.overbooked && (
        <Alert severity="warning" icon={<AccessTimeIcon />} sx={{ mb: 2, borderRadius: 3 }}>
          <Typography variant="subtitle2" fontWeight="bold">
            הגרלה ממתינה
          </Typography>
          <Typography variant="body2">
            {drawWhen ? `ההגרלה ב-${drawWhen}` : "—"}
          </Typography>
          <Typography variant="caption">
            רשומים: {lotteryData.signups ?? 0} (מקסימום: {maxPlayers})
          </Typography>
        </Alert>
      )}

      <GameParticipantsList
        gameId={gameId}
        participants={participants}
        organizerId={organizerId}
        initialManagers={initialManagers}
        maxPlayers={maxPlayers}
        finished={finished}
        confirmedCount={confirmedCount}
        suppressOpenSlots={drawInProgress}
        teams={initialTeams}
      />

      {lotteryData?.enabled &&
        lotteryData.pending &&
        lotteryData.overbooked &&
        waitlistParticipants.length > 0 && (
          <Box mt={3}>
            <Card
              elevation={0}
              sx={(t) => ({
                borderRadius: 2.5,
                border: "1px solid",
                bgcolor: alpha(t.palette.warning.main, 0.08),
                borderColor: alpha(t.palette.warning.main, 0.3),
              })}
            >
              <CardContent>
                <Typography variant="subtitle1" fontWeight="bold" gutterBottom color="warning.dark">
                  רשימת המתנה / מאגר הגרלה
                </Typography>
                <List disablePadding>
                  {waitlistParticipants.map((p) => (
                    <Link key={p.id} href={`/users/${p.id}`} passHref legacyBehavior>
                      <ListItemButton
                        component="a"
                        sx={{ borderRadius: 3, mb: 1, border: "1px solid", borderColor: "divider", bgcolor: "background.paper" }}
                      >
                        <ListItemAvatar>
                          <Avatar src={p.avatar} alt={normalizeName(p.name) || p.id} name={normalizeName(p.name) || p.id} size="sm" />
                        </ListItemAvatar>
                        <ListItemText primary={normalizeName(p.name) || p.id} secondary="ממתין להגרלה" />
                        <Chip label="רשימת המתנה" size="small" color="warning" variant="outlined" />
                      </ListItemButton>
                    </Link>
                  ))}
                </List>
              </CardContent>
            </Card>
          </Box>
        )}
    </>
  );
}
