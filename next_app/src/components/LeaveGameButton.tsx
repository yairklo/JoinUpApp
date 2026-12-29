"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { useAuth, SignedIn, SignedOut, SignInButton } from "@clerk/nextjs";

// MUI Imports
import Button from "@mui/material/Button";
import CircularProgress from "@mui/material/CircularProgress";
import Typography from "@mui/material/Typography";
import Box from "@mui/material/Box";
import Dialog from "@mui/material/Dialog";
import DialogActions from "@mui/material/DialogActions";
import DialogContent from "@mui/material/DialogContent";
import DialogContentText from "@mui/material/DialogContentText";
import DialogTitle from "@mui/material/DialogTitle";
import ExitToAppIcon from "@mui/icons-material/ExitToApp";
import LoginIcon from "@mui/icons-material/Login";

import { gamesApi } from "@/services/api/games";
import { mapLeaveError } from "@/utils/apiError";

export default function LeaveGameButton({
  gameId,
  onLeft,
  currentPlayers = 0,
  alwaysConfirm = false,
  leaveLabel = "צא מהמשחק",
}: {
  gameId: string;
  onLeft?: (updatedGame?: any) => void;
  currentPlayers?: number;
  alwaysConfirm?: boolean;
  leaveLabel?: string;
}) {
  const { getToken } = useAuth();
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openConfirm, setOpenConfirm] = useState(false);

  const isLastPlayer = currentPlayers === 1;

  const handleClick = () => {
    if (alwaysConfirm || isLastPlayer) {
      setOpenConfirm(true);
    } else {
      leave();
    }
  };

  async function leave() {
    setOpenConfirm(false); // Ensure closed if coming from dialog
    setError(null);
    setLoading(true);
    try {
      const token = await getToken().catch(() => "");
      const data = await gamesApi.leave(gameId, token || "");
      if (data.deleted) {
        router.push('/');
        return;
      }

      if (onLeft) onLeft(data);
    } catch (e: unknown) {
      setError(mapLeaveError(e));
    } finally {
      setLoading(false);
    }
  }

  return (
    <Box display="flex" flexDirection="column" alignItems="flex-end">
      <SignedOut>
        <SignInButton mode="modal">
          <Button variant="outlined" color="primary" size="small" startIcon={<LoginIcon />}>
            התחבר
          </Button>
        </SignInButton>
      </SignedOut>

      <SignedIn>
        <Button
          onClick={handleClick}
          disabled={loading}
          variant="outlined"
          color="error"
          size="small"
          data-testid="leave-game"
          startIcon={loading ? <CircularProgress size={20} color="inherit" /> : <ExitToAppIcon />}
        >
          {loading ? "יוצא..." : leaveLabel}
        </Button>
        {error && (
          <Typography variant="caption" color="error" sx={{ mt: 0.5 }}>
            {error}
          </Typography>
        )}
      </SignedIn>

      <Dialog
        open={openConfirm}
        onClose={() => setOpenConfirm(false)}
        aria-labelledby="alert-dialog-title"
        aria-describedby="alert-dialog-description"
        dir="rtl"
      >
        <DialogTitle id="alert-dialog-title">
          {isLastPlayer ? "עזיבת המשחק ומחיקתו" : "ביטול השתתפות"}
        </DialogTitle>
        <DialogContent>
          <DialogContentText id="alert-dialog-description">
            {isLastPlayer
              ? "אתה השחקן האחרון במשחק. עזיבתך תגרום למחיקת המשחק לצמיתות. האם להמשיך?"
              : "האם לבטל את ההשתתפות במשחק?"}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setOpenConfirm(false)} color="primary">
            חזרה
          </Button>
          <Button onClick={leave} color="error" autoFocus data-testid="leave-confirm">
            {isLastPlayer ? "מחיקה ויציאה" : "כן, לבטל השתתפות"}
          </Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}