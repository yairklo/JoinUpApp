"use client";

import { useState } from "react";
import { useAuth } from "@clerk/nextjs";
import { useRouter } from "next/navigation";
import {
  Alert,
  Button,
  FormControlLabel,
  Stack,
  Switch,
  TextField,
  Typography,
} from "@mui/material";

type Player = { participantId: string; name: string; guest: boolean };
type Claim = { claimId: string; name: string; participantId: string };
type Roster = {
  version: string;
  players: Player[];
  requireClaimApproval: boolean;
};

export default function GuestRosterPanel({ gameId }: { gameId: string }) {
  const { getToken } = useAuth();
  const router = useRouter();
  const [roster, setRoster] = useState<Roster>();
  const [claims, setClaims] = useState<Claim[]>([]);
  const [names, setNames] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [link, setLink] = useState("");
  async function action(op?: string, data: object = {}) {
    setBusy(true);
    setError(false);
    setLink("");
    try {
      const token = await getToken();
      async function post(name: string, args: object = {}) {
        const response = await fetch(
          `${process.env.NEXT_PUBLIC_API_URL || ""}/api/roster/${name}`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ gameId, ...args }),
          },
        );
        if (!response.ok) throw new Error();
        return response.json();
      }
      if (op) {
        const result = await post(op, {
          ...data,
          idempotencyKey: crypto.randomUUID(),
        });
        if (result.href) setLink(result.href);
        if (op === "add_players") setNames("");
        if (["add_players", "review_claim", "remove_players"].includes(op))
          router.refresh();
      }
      setRoster(await post("get_roster"));
      setClaims((await post("list_claims")).claims);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  const players = names
    .split(/[,\n]/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((name) => ({ name }));
  const guests = roster?.players.filter((p) => p.guest) || [];
  return (
    <Stack spacing={1.5} dir="rtl">
      <Button disabled={busy} onClick={() => action()}>
        {roster ? "רענון רשימת אורחים" : "ניהול אורחים וקישורי הצטרפות"}
      </Button>
      {error && (
        <Alert severity="error">
          הפעולה לא הושלמה. רעננו את הרשימה ובדקו שיש מקום בסגל ושהמשחק פתוח
          לשינויים.
        </Alert>
      )}
      {roster && (
        <>
          <FormControlLabel
            control={
              <Switch
                disabled={busy}
                checked={roster.requireClaimApproval}
                onChange={(_, checked) =>
                  action("set_claim_policy", { requireClaimApproval: checked })
                }
              />
            }
            label="דרוש אישור מנהל לקישור מקום שמור"
          />
          <TextField
            multiline
            minRows={2}
            label="שמות אורחים, מופרדים בפסיק או בשורה חדשה"
            value={names}
            onChange={(e) => setNames(e.target.value)}
          />
          <Button
            variant="contained"
            disabled={!players.length || busy}
            onClick={() => action("add_players", { players })}
          >
            הוספת אורחים ({players.length})
          </Button>
          {guests.length > 0 && (
            <>
              <Typography variant="body2">
                קישור קבוצתי מציג את שמות האורחים.{" "}
                {roster.requireClaimApproval
                  ? "כל בחירה תישלח לאישורכם."
                  : "כל מי שמקבל אותו יכול לבחור מקום פנוי ולקשר אותו מיד לחשבון שלו."}{" "}
                הקישורים תקפים ל־24 שעות. יצירת קישור חדש מחליפה את הקודם מאותו
                סוג.
              </Typography>
              <Button
                disabled={busy}
                onClick={() => action("create_roster_link")}
              >
                יצירת קישור קבוצתי
              </Button>
              <Button
                disabled={busy}
                onClick={() => action("revoke_roster_link")}
              >
                ביטול הקישור הקבוצתי
              </Button>
              {guests.map(({ participantId, name }) => (
                <Stack
                  key={participantId}
                  direction="row"
                  flexWrap="wrap"
                  alignItems="center"
                  gap={1}
                >
                  <Typography>{name}</Typography>
                  <Button
                    disabled={busy}
                    onClick={() =>
                      action("create_claim_link", { participantId })
                    }
                  >
                    קישור אישי
                  </Button>
                  <Button
                    disabled={busy}
                    onClick={() =>
                      action("revoke_claim_link", { participantId })
                    }
                  >
                    ביטול קישור אישי
                  </Button>
                  <Button
                    disabled={busy}
                    color="error"
                    onClick={() => {
                      if (window.confirm(`להסיר את ${name}?`))
                        action("remove_players", {
                          participantIds: [participantId],
                          version: roster.version,
                        });
                    }}
                  >
                    הסרה
                  </Button>
                </Stack>
              ))}
            </>
          )}
          {link && (
            <TextField
              label="קישור לשיתוף"
              value={link}
              inputProps={{ readOnly: true, dir: "ltr" }}
              onFocus={(e) => e.target.select()}
            />
          )}
          {claims.map(({ name, participantId, claimId }) => (
            <Stack
              key={claimId}
              direction="row"
              flexWrap="wrap"
              alignItems="center"
            >
              <Typography>
                {name} מבקש לקשר את המקום של{" "}
                {guests.find((p) => p.participantId === participantId)?.name}
              </Typography>
              <Button
                disabled={busy}
                onClick={() =>
                  action("review_claim", { claimId, approve: true })
                }
              >
                אישור
              </Button>
              <Button
                disabled={busy}
                onClick={() =>
                  action("review_claim", { claimId, approve: false })
                }
              >
                דחייה
              </Button>
            </Stack>
          ))}
        </>
      )}
    </Stack>
  );
}
