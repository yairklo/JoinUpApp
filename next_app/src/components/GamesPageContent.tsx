"use client";

import { useState } from "react";
import Box from "@mui/material/Box";
import Stack from "@mui/material/Stack";
import Container from "@mui/material/Container";
import { alpha } from "@mui/material/styles";

import MyJoinedGames from "@/components/MyJoinedGames";
import ManageSection from "@/components/ManageSection";
import GamesByDateClient from "@/components/GamesByDateClient";
import GamesByFriendsClient from "@/components/GamesByFriendsClient";
import GamesByCityClient from "@/components/GamesByCityClient";
import SeriesSectionClient from "@/components/SeriesSectionClient";
import MySeriesRail from "@/components/MySeriesRail";
import LoginInventoryToast from "@/components/LoginInventoryToast";
import SportFilterBar from "@/components/SportFilterBar";
import { SportFilter } from "@/utils/sports";


import { GameUpdateProvider } from "@/context/GameUpdateContext";

export default function GamesPageContent({
    signedIn,
    initialDate,
    fieldId,
}: {
    /** Guests get real games first; what is personal to an account moves to the end. */
    signedIn: boolean;
    initialDate: string;
    fieldId?: string;
}) {
    const [sportFilter, setSportFilter] = useState<SportFilter>("ALL");

    return (
        <GameUpdateProvider>
            <Container
                maxWidth="md"
                sx={{
                    px: { xs: 2, sm: 3 },
                    pb: { xs: 2, md: 4 },
                }}
            >
                <Stack spacing={{ xs: 2.5, md: 4 }} id="games-feed" sx={{ scrollMarginTop: "72px" }}>

                    {/* Sticky sport filters on mobile: one full-bleed glass strip */}
                    <Box
                        sx={(t) => ({
                            position: { xs: "sticky", md: "static" },
                            top: { xs: 56, md: "auto" },
                            zIndex: 5,
                            // !important: Stack resets direct children's margins, which would undo the full bleed
                            marginInline: { xs: "-16px !important", sm: "0 !important" },
                            px: { xs: 2, sm: 0 },
                            py: { xs: 1, md: 0 },
                            bgcolor: { xs: alpha(t.palette.background.default, 0.82), md: "transparent" },
                            backdropFilter: { xs: "saturate(180%) blur(14px)", md: "none" },
                            boxShadow: { xs: `inset 0 -1px 0 ${t.palette.divider}`, md: "none" },
                            mb: { xs: 0, md: -2 },
                        })}
                    >
                        <SportFilterBar value={sportFilter} onChange={setSportFilter} />
                    </Box>

                    <ManageSection />

                    <MySeriesRail />

                    {signedIn && (
                        <Box>
                            <MyJoinedGames sportFilter={sportFilter} />
                        </Box>
                    )}

                    {!signedIn && (
                        <Box>
                            <GamesByCityClient sportFilter={sportFilter} />
                        </Box>
                    )}

                    <Box>
                        <SeriesSectionClient sportFilter={sportFilter} />
                    </Box>

                    {signedIn && (
                        <Box>
                            <GamesByCityClient sportFilter={sportFilter} />
                        </Box>
                    )}

                    <Box>
                        <GamesByFriendsClient sportFilter={sportFilter} />
                    </Box>

                    <Box>
                        <GamesByDateClient
                            initialDate={initialDate}
                            fieldId={fieldId}
                            sportFilter={sportFilter}
                        />
                    </Box>

                    {!signedIn && (
                        <Box>
                            <MyJoinedGames sportFilter={sportFilter} />
                        </Box>
                    )}

                </Stack>
            </Container>
            <LoginInventoryToast />
        </GameUpdateProvider>
    );
}
