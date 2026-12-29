import React, { useEffect, useState } from "react";
import { TouchableOpacity, Text, ActivityIndicator, View } from "react-native";
import { gamesApi } from "@/services/api";
import { useAuth, useUser } from "@clerk/clerk-expo";
import { useGameUpdate } from "@/context/GameUpdateContext";
import { Ionicons } from "@expo/vector-icons";
import { useTranslation } from "react-i18next";
import { hasWaitlistOffer } from "@/utils/waitlistOffer";
import { guestJoinClosedLabel, isGuestRegistrationClosed, lotteryViewerCopy } from "@joinup/shared/gameViewerCopy";
import { mapJoinAlert } from "@/utils/apiError";
import { appAlert } from "@/i18n/appAlert";

export default function JoinGameButton({
    gameId,
    registrationOpensAt,
    joinPolicy,
    viewerParticipationStatus,
    waitlistOfferPending,
    isFull,
    lotteryEnabled,
    lotteryPending,
    lotteryExecutedAt,
    lotteryAt,
    guestRegistrationOpensAt,
    viewerIsInsider,
    onJoined,
    onRequestSent,
}: {
    gameId: string;
    registrationOpensAt?: string | null;
    joinPolicy?: "INSTANT" | "REQUIRES_APPROVAL";
    viewerParticipationStatus?: "PENDING" | "CONFIRMED" | "WAITLISTED" | "REJECTED" | "NOT_SELECTED" | null;
    waitlistOfferPending?: boolean;
    /** Game.lotteryEnabled. Separate from lotteryPending so a finished draw is not treated as still open. */
    lotteryEnabled?: boolean;
    lotteryPending?: boolean;
    lotteryExecutedAt?: string | null;
    lotteryAt?: string | null;
    guestRegistrationOpensAt?: string | null;
    /** false = guest. Undefined means the caller does not know, so the button stays enabled. */
    viewerIsInsider?: boolean;
    /** When true, join goes to the standby queue — do not bump currentPlayers. */
    isFull?: boolean;
    onJoined?: () => void;
    onRequestSent?: () => void;
}) {
    const { getToken } = useAuth();
    const { user } = useUser();
    const { t, i18n } = useTranslation();
    const { notifyGameUpdate } = useGameUpdate();
    const [loading, setLoading] = useState(false);
    const offerFromProps = hasWaitlistOffer({
        waitlistOfferPending,
        viewerParticipationStatus,
        joinPolicy,
    });
    const [pending, setPending] = useState(false);
    const [offerPending, setOfferPending] = useState(offerFromProps);
    const [waitlisted, setWaitlisted] = useState(
        viewerParticipationStatus === "WAITLISTED" && !offerFromProps
    );

    useEffect(() => {
        const offer = hasWaitlistOffer({
            waitlistOfferPending,
            viewerParticipationStatus,
            joinPolicy,
        });
        setOfferPending(offer);
        
        // If it's PENDING and not an offer, the user is waiting for organizer approval.
        const isWaitingForApproval = viewerParticipationStatus === "PENDING" && !offer;
        setPending(isWaitingForApproval);
        
        setWaitlisted(viewerParticipationStatus === "WAITLISTED" && !offer);
    }, [viewerParticipationStatus, waitlistOfferPending, joinPolicy]);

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

    const now = new Date();
    const openDate = registrationOpensAt ? new Date(registrationOpensAt) : null;
    const isRegistrationClosed = openDate && now < openDate;
    const isGuestClosed = isGuestRegistrationClosed({ viewerIsInsider, guestRegistrationOpensAt, now });

    const join = async () => {
        if (isRegistrationClosed || isGuestClosed || loading || pending || offerPending) return;
        setLoading(true);
        try {
            const token = await getToken().catch(() => "");
            if (!token) throw new Error("Unauthorized");

            const result = await gamesApi.join(gameId, token);
            if (result.pending) {
                setPending(true);
                if (onRequestSent) onRequestSent();
                return;
            }

            if (result.viewerParticipationStatus === "WAITLISTED" || isFull) {
                // Waitlist join — keep roster count stable; only bump waitlist locally.
                setWaitlisted(true);
                notifyGameUpdate(gameId, "waitlist", user?.id || "");
                appAlert(t('common.success', 'הצלחה'), t('game.joinWaitlistSuccess', 'נרשמת לרשימת ההמתנה'));
                if (onJoined) onJoined();
                return;
            }

            notifyGameUpdate(gameId, "join", user?.id || "");
            if (onJoined) onJoined();
        } catch (e: any) {
            console.error("Join Failed:", e);
            appAlert(t('common.error', 'שגיאה'), mapJoinAlert(e, t('game.joinFailed', 'ההצטרפות למשחק נכשלה')));
        } finally {
            setLoading(false);
        }
    };

    const confirmWaitlist = async (accept: boolean) => {
        if (loading) return;
        setLoading(true);
        try {
            const token = await getToken().catch(() => "");
            if (!token) throw new Error("Unauthorized");
            await gamesApi.waitlistConfirm(gameId, accept, token);
            setOfferPending(false);
            if (accept) {
                notifyGameUpdate(gameId, "join", user?.id || "");
            } else {
                setWaitlisted(false);
            }
            appAlert(
                t('common.success', 'הצלחה'),
                accept
                    ? t('game.waitlistOfferJoined', 'הצטרפת למשחק בהצלחה!')
                    : t('game.waitlistOfferDeclined', 'ויתרת על המקום בהצלחה')
            );
            if (onJoined) onJoined();
        } catch (e: any) {
            console.error("Waitlist confirm failed:", e);
            appAlert(t('common.error', 'שגיאה'), e?.message || t('game.waitlistProcessFailed', 'לא הצלחנו לעבד את אישור רשימת ההמתנה'));
        } finally {
            setLoading(false);
        }
    };

    if (offerPending) {
        return (
            <View className="gap-2">
                <Text className="text-amber-800 dark:text-amber-300 font-bold text-xs text-center mb-1">
                    {t('game.waitlistOfferSpotAvailable', 'התפנה מקום במשחק! המקום שמור לך.')}
                </Text>
                <View className="flex-row gap-2">
                    <TouchableOpacity accessibilityRole="button"
                        onPress={() => confirmWaitlist(true)}
                        disabled={loading}
                        className={`flex-1 flex-row items-center justify-center p-3 rounded-xl ${loading ? 'bg-green-400' : 'bg-green-600'}`}
                    >
                        {loading ? (
                            <ActivityIndicator size="small" color="white" />
                        ) : (
                            <Text numberOfLines={1} className="text-white font-bold text-sm">{t('game.confirmJoin', 'אישור הצטרפות')}</Text>
                        )}
                    </TouchableOpacity>
                    <TouchableOpacity accessibilityRole="button"
                        onPress={() => confirmWaitlist(false)}
                        disabled={loading}
                        className={`flex-1 flex-row items-center justify-center p-3 rounded-xl ${loading ? 'bg-red-400' : 'bg-red-600'}`}
                    >
                        <Text numberOfLines={1} className="text-white font-bold text-sm">{t('game.declineSpot', 'ויתור')}</Text>
                    </TouchableOpacity>
                </View>
            </View>
        );
    }

    if (waitlisted) {
        return (
            <TouchableOpacity
                disabled
                className="bg-gray-100 dark:bg-cyber-border flex-row items-center justify-center p-3 rounded-xl border border-gray-200 dark:border-cyber-border"
            >
                <Ionicons name="time-outline" size={16} color="#6b7280" />
                <Text numberOfLines={1} ellipsizeMode="tail" className="ml-2 text-gray-600 dark:text-cyber-muted font-bold flex-shrink">
                    {poolCopy ? poolCopy.title : t('game.waitlisted', 'ברשימת המתנה')}
                </Text>
            </TouchableOpacity>
        );
    }

    if (pending) {
        return (
            <TouchableOpacity
                disabled
                className="bg-amber-50 dark:bg-amber-950 flex-row items-center justify-center p-3 rounded-xl border border-amber-200 dark:border-amber-800"
            >
                <Ionicons name="time-outline" size={16} color="#b45309" />
                <Text numberOfLines={1} ellipsizeMode="tail" className="ml-2 text-amber-700 dark:text-amber-300 font-bold flex-shrink">{t("game.requestPending")}</Text>
            </TouchableOpacity>
        );
    }

    if (isRejectedTerminal) {
        return (
            <TouchableOpacity
                disabled
                className="bg-gray-100 dark:bg-cyber-border flex-row items-center justify-center p-3 rounded-xl border border-gray-200 dark:border-cyber-border"
            >
                <Ionicons name="close-circle-outline" size={16} color="#6b7280" />
                <Text numberOfLines={1} ellipsizeMode="tail" className="ml-2 text-gray-500 dark:text-cyber-muted font-bold flex-shrink">{t("game.requestRejected")}</Text>
            </TouchableOpacity>
        );
    }

    if (isRegistrationClosed && openDate) {
        const timeStr = openDate.toLocaleTimeString(i18n.language === 'en' ? 'en-US' : 'he-IL', { hour: '2-digit', minute: '2-digit' });
        return (
            <TouchableOpacity
                disabled
                className="bg-gray-100 dark:bg-cyber-border flex-row items-center justify-center p-3 rounded-xl border border-gray-200 dark:border-cyber-border"
            >
                <Ionicons name="lock-closed" size={16} color="#6b7280" />
                <Text numberOfLines={1} ellipsizeMode="tail" className="ml-2 text-gray-500 dark:text-cyber-muted font-bold flex-shrink">{t("game.opensAt", { time: timeStr })}</Text>
            </TouchableOpacity>
        );
    }

    if (isGuestClosed) {
        return (
            <TouchableOpacity
                disabled
                testID="join-guest-closed"
                className="bg-gray-100 dark:bg-cyber-border flex-row items-center justify-center p-3 rounded-xl border border-gray-200 dark:border-cyber-border"
            >
                <Ionicons name="lock-closed" size={16} color="#6b7280" />
                <Text numberOfLines={1} ellipsizeMode="tail" className="ml-2 text-gray-500 dark:text-cyber-muted font-bold flex-shrink">
                    {guestJoinClosedLabel(guestRegistrationOpensAt)}
                </Text>
            </TouchableOpacity>
        );
    }

    const label = isFull
        ? t('game.joinWaitlist', 'הצטרף לרשימת המתנה')
        : joinPolicy === "REQUIRES_APPROVAL"
            ? t("game.requestToJoin")
            : t("game.join");

    return (
        <TouchableOpacity accessibilityRole="button"
            testID="game-join-button"
            onPress={join}
            disabled={loading}
            className={`flex-row items-center justify-center p-3 rounded-xl shadow-sm ${loading ? 'bg-brand-soft' : 'bg-brand'}`}
        >
            {loading ? (
                <ActivityIndicator size="small" color="white" />
            ) : (
                <>
                    <Ionicons name={isFull ? "hourglass-outline" : "add"} size={20} color="white" />
                    <Text numberOfLines={1} ellipsizeMode="tail" className="ml-1 text-white font-bold text-base flex-shrink">
                        {label}
                    </Text>
                </>
            )}
        </TouchableOpacity>
    );
}
