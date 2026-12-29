"use client";

import { useState } from "react";
import { useUser } from "@clerk/nextjs";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Button from "@mui/material/Button";
import Typography from "@mui/material/Typography";
import Box from "@mui/material/Box";
import CalendarTodayIcon from "@mui/icons-material/CalendarToday";
import GroupIcon from "@mui/icons-material/Group";
import Tooltip from "@mui/material/Tooltip";
import Chip from "@mui/material/Chip";

import { useGamesByDate } from "@/hooks/useGamesByDate";
import { useGameUpdate } from "@/context/GameUpdateContext";
import { SportFilter, sportLabel } from "@/utils/sports";
import { formatJerusalemDate, formatJerusalemDateLong } from "@/utils/timezone";

import GamesDateNav from "@/components/GamesDateNav";
import GameCardSkeletonRow from "@/components/GameCardSkeletonRow";
import GameHeaderCard from "@/components/GameHeaderCard";
import JoinGameButton from "@/components/JoinGameButton";
import LeaveGameButton from "@/components/LeaveGameButton";
import GamesHorizontalList from "@/components/GamesHorizontalList";
import InlineErrorRow from "@/components/InlineErrorRow";
import { canLeaveGame } from "@/utils/leaveGame";
import { buildSearchHref } from "@/utils/searchHref";
import EmptyState from "@/components/ui/EmptyState";
import EventBusyRoundedIcon from "@mui/icons-material/EventBusyRounded";

export default function GamesByDateClient({
  initialDate,
  fieldId,
  sportFilter = "ALL",
}: {
  initialDate: string;
  fieldId?: string;
  sportFilter?: SportFilter;
}) {
  const [networkGames, setNetworkGames] = useState(false);
  const { selectedDate, setSelectedDate, loading, error, refetch, groups } = useGamesByDate(initialDate, fieldId, networkGames);

  const { user } = useUser();
  const router = useRouter();
  const userId = user?.id || "";
  const { notifyGameUpdate } = useGameUpdate();
  // Jerusalem-local date, not UTC -- toISOString() disagrees with the local calendar day
  // for a few hours around midnight Israel time (see frontend_rules.md §2.1).
  const todayIso = formatJerusalemDate(new Date());

  const currentDayGames = (groups[selectedDate] || []).filter((g) => {
    if (sportFilter === "ALL") return true;
    return g.sport === sportFilter;
  });

  const renderGameCard = (g: any) => {
    const joined = !!userId && (g.participants || []).some((p: any) => p.id === userId);
    const mainTitle = g.title || g.fieldName;
    const subtitle = g.title ? `${g.fieldName} • ${g.fieldLocation}` : g.fieldLocation;

    return (
      <GameHeaderCard
        key={g.id}
        time={g.time}
        date={g.date && g.date.includes('-') ? g.date.split('-').reverse().join('/') : g.date}
        durationHours={g.duration ?? 1}
        title={mainTitle}
        subtitle={subtitle}
        currentPlayers={g.currentPlayers}
        maxPlayers={g.maxPlayers}
        sport={g.sport}
        coverImage={g.imageUrl || g.seriesImageUrl || g.fieldImage}
        teamSize={g.teamSize}
        price={g.price}
        isJoined={joined}
        isFriendsOnly={g.isFriendsOnly}
        href={`/games/${g.id}`}
      >
        {joined ? (
          canLeaveGame(g, userId) ? (
          <LeaveGameButton
            gameId={g.id}
            currentPlayers={g.currentPlayers}
            onLeft={() => {
              notifyGameUpdate(g.id, 'leave', userId);
              router.refresh();
            }}
          />
          ) : null
        ) : (
          <JoinGameButton
            gameId={g.id}
            registrationOpensAt={g.registrationOpensAt}
            joinPolicy={g.joinPolicy}
            viewerParticipationStatus={g.viewerParticipationStatus}
            lotteryEnabled={!!g.lotteryEnabled}
            lotteryPending={!!g.lotteryPending}
            lotteryAt={g.lotteryAt}
            onJoined={() => {
              notifyGameUpdate(g.id, 'join', userId);
              router.refresh();
            }}
          />
        )}
      </GameHeaderCard>
    );
  };

  return (
    <Box>
      <Box display="flex" alignItems="center" gap={1} mb={0.5} px={1}>
        <CalendarTodayIcon sx={{ fontSize: 18, color: "text.secondary" }} />
        <Typography variant="subtitle2" component="h2" color="text.secondary" fontWeight={700}>
          חיפוש לפי תאריך
        </Typography>
      </Box>

      <Box mb={2}>
        <GamesDateNav
          selectedDate={selectedDate}
          fieldId={fieldId}
          onSelectDate={(d) => setSelectedDate(d)}
        />
      </Box>

      <Box display="flex" justifyContent="flex-start" mb={2} px={1}>
        <Tooltip title={user ? "מציג משחקים של חברים וחברים של חברים" : "זמין למשתמשים מחוברים בלבד"}>
          <span>
            <Button
              variant={networkGames ? "contained" : "outlined"}
              size="small"
              disabled={!user}
              onClick={() => setNetworkGames(!networkGames)}
              startIcon={<GroupIcon />}
              endIcon={networkGames ? <Chip size="small" label="פעיל" sx={{ height: 18, fontSize: "0.65rem", bgcolor: "rgba(255,255,255,0.25)", color: "inherit" }} /> : undefined}
              sx={{ borderRadius: 8, textTransform: "none", fontWeight: 600 }}
            >
              רשת המכרים
            </Button>
          </span>
        </Tooltip>
      </Box>

      {loading && currentDayGames.length === 0 ? (
        <GameCardSkeletonRow />
      ) : error && currentDayGames.length === 0 ? (
        <InlineErrorRow message={error} onRetry={refetch} />
      ) : currentDayGames.length === 0 ? (
        <Box px={1}>
          <EmptyState
            icon={<EventBusyRoundedIcon />}
            title={
              sportFilter !== "ALL"
                ? `אין משחקי ${sportLabel(sportFilter)} ב${formatJerusalemDateLong(selectedDate)}`
                : `אין משחקים ב${formatJerusalemDateLong(selectedDate)}`
            }
            description="במפת המשחקים תמצאו את כל המשחקים של השבוע — או פתחו משחק בעצמכם."
            actions={
              <>
                <Button component={Link} href="/search" variant="contained" size="small">
                  למפת המשחקים
                </Button>
                {selectedDate !== todayIso ? (
                  <Button size="small" variant="outlined" onClick={() => setSelectedDate(todayIso)}>
                    חזור להיום
                  </Button>
                ) : (
                  <Button component={Link} href="/games/new" size="small" variant="outlined">
                    פתח משחק
                  </Button>
                )}
              </>
            }
          />
        </Box>
      ) : (
        <GamesHorizontalList
          title={`משחקים בתאריך ${formatJerusalemDateLong(selectedDate)}`}
          seeAllHref={buildSearchHref({ sport: sportFilter, date: selectedDate })}
          isRefreshing={loading}
        >
          {currentDayGames.map(renderGameCard)}
        </GamesHorizontalList>
      )}
    </Box>
  );
}