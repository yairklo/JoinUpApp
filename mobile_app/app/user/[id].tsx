import { View, Text, ActivityIndicator, TouchableOpacity, ScrollView, Alert } from 'react-native';
import React, { useEffect, useState } from 'react';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useUser, useAuth } from '@clerk/clerk-expo';
import { usersApi, UserProfile, ProfileMatch } from '../../src/services/api/users';
import FontAwesome from '@expo/vector-icons/FontAwesome';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import LoadingMotif from '@/components/loading/LoadingMotif';
import { SPORT_MAPPING, SPORT_EMOJI } from '@/utils/sports';
import MuteNotificationsButton from '@/components/MuteNotificationsButton';
import { getErrorCode, mapFriendRequestError } from '@/utils/apiError';
import ProfileStats from '@/components/ProfileStats';
import MatchResultBadge from '@/components/MatchResultBadge';
import ReportPlayerEntry from '@/components/ReportPlayerEntry';
import SafeImage from '@/components/SafeImage';
import { appAlert } from '@/i18n/appAlert';
import BackButton from '@/components/ui/BackButton';

const PAGE_SIZE = 5;

export default function UserProfileScreen() {
    const { id } = useLocalSearchParams<{ id: string }>();
    const router = useRouter();
    const { user: currentUser } = useUser();
    const { getToken } = useAuth();
    const { t } = useTranslation();

    const [profile, setProfile] = useState<UserProfile | null>(null);
    const [loading, setLoading] = useState(true);
    // Set when the profile request itself failed (429, offline, 5xx): show a retry, not "user not found".
    const [loadError, setLoadError] = useState<'rateLimited' | 'failed' | null>(null);
    
    // Relationship state: 'friends', 'pending_incoming', 'pending_outgoing', 'none', 'self'
    const [relationship, setRelationship] = useState<string>('none');
    const [actionLoading, setActionLoading] = useState(false);
    const [isBlocked, setIsBlocked] = useState(false);

    // Match history pagination
    const [matches, setMatches] = useState<ProfileMatch[]>([]);
    const [hasMore, setHasMore] = useState(false);
    const [loadingMore, setLoadingMore] = useState(false);

    useEffect(() => {
        if (!id || !currentUser?.id) return;
        
        if (id === currentUser.id) {
            setRelationship('self');
            // If it's themselves, redirect them to their own profile screen
            router.replace('/user/profile');
            return;
        }

        loadUserData();
    }, [id, currentUser?.id]);

    const handleToggleBlock = () => {
        const doToggle = async () => {
            try {
                setActionLoading(true);
                const token = await getToken();
                if (!token) return;
                if (isBlocked) {
                    await usersApi.unblockUser(id, token);
                    setIsBlocked(false);
                } else {
                    await usersApi.blockUser(id, token);
                    setIsBlocked(true);
                    setRelationship('none');
                }
            } catch (err) {
                console.error('Error toggling block', err);
                appAlert(t('common.error', 'Error'), t('profile.blockFailed', 'הפעולה נכשלה. נסו שוב.'));
            } finally {
                setActionLoading(false);
            }
        };
        if (isBlocked) {
            doToggle();
            return;
        }
        Alert.alert(
            t('profile.blockConfirmTitle', 'לחסום את {{name}}?', { name: profile?.name || '' }),
            t('profile.blockConfirmBody', 'לא תראו יותר הודעות ותגובות מהמשתמש הזה, והוא לא יוכל לשלוח לכם הודעות או בקשות חברות. אפשר לבטל את החסימה בכל עת.'),
            [
                { text: t('common.cancel', 'ביטול'), style: 'cancel' },
                { text: t('profile.block', 'חסימת משתמש'), style: 'destructive', onPress: doToggle },
            ]
        );
    };

    const loadUserData = async () => {
        try {
            setLoading(true);
            setLoadError(null);
            const token = await getToken();
            // No token yet (e.g. right after app resume): a retriable failure, not "user not found".
            if (!token) throw new Error('No auth token');

            // Fetch profile
            const profileData = await usersApi.getProfile(id, token);
            setProfile(profileData);
            const initialMatches = profileData.matchHistory || [];
            setMatches(initialMatches);
            setHasMore(initialMatches.length === PAGE_SIZE);

            // Block state (best effort)
            usersApi.getBlockedUsers(token)
                .then((list) => setIsBlocked(list.some((b) => b.id === id)))
                .catch(() => { });

            // Fetch relationships to determine status
            const [friends, incoming, outgoing] = await Promise.all([
                usersApi.getFriends(currentUser!.id, token),
                usersApi.getIncomingRequests(currentUser!.id, token),
                usersApi.getOutgoingRequests(currentUser!.id, token)
            ]);

            if (friends.some(f => f.id === id)) {
                setRelationship('friends');
            } else if (outgoing.some((req) => req.receiver?.id === id || req.receiverId === id)) {
                setRelationship('pending_outgoing');
            } else if (incoming.some((req) => req.requester?.id === id || req.senderId === id)) {
                setRelationship('pending_incoming');
            } else {
                setRelationship('none');
            }
        } catch (error) {
            console.error('Error loading user profile:', error);
            setLoadError((error as { status?: number })?.status === 429 ? 'rateLimited' : 'failed');
        } finally {
            setLoading(false);
        }
    };

    const handleAddFriend = async () => {
        try {
            setActionLoading(true);
            const token = await getToken();
            if (!token) return;
            await usersApi.sendFriendRequest(id, token);
            setRelationship('pending_outgoing');
        } catch (error) {
            appAlert(t('common.error', 'Error'), mapFriendRequestError(error));
            if (getErrorCode(error) === 'INCOMING_REQUEST_EXISTS') {
                await loadUserData();
            }
        } finally {
            setActionLoading(false);
        }
    };

    const handleRemoveFriend = async () => {
        try {
            setActionLoading(true);
            const token = await getToken();
            if (!token) return;
            await usersApi.removeFriend(currentUser!.id, id, token);
            setRelationship('none');
        } catch (error) {
            appAlert(t('common.error', 'Error'), t('profile.failedToRemove', 'Failed to remove friend.'));
        } finally {
            setActionLoading(false);
        }
    };

    const handleAcceptRequest = async () => {
        try {
            setActionLoading(true);
            const token = await getToken();
            if (!token) return;
            
            // We need the request ID, so we fetch incoming again
            const incoming = await usersApi.getIncomingRequests(currentUser!.id, token);
            const request = incoming.find((req) => req.requester?.id === id || req.senderId === id);
            if (request) {
                await usersApi.acceptFriendRequest(request.id, token);
                setRelationship('friends');
            }
        } catch (error) {
            appAlert(t('common.error', 'Error'), t('profile.failedToAccept', 'Failed to accept request.'));
        } finally {
            setActionLoading(false);
        }
    };

    const handleLoadMore = async () => {
        setLoadingMore(true);
        try {
            const token = await getToken();
            if (!token) return;
            const next = await usersApi.getMatchHistory(id, matches.length, PAGE_SIZE, token);
            setMatches((prev) => [...prev, ...next]);
            setHasMore(next.length === PAGE_SIZE);
        } catch (error) {
            console.error('Failed to load more matches:', error);
        } finally {
            setLoadingMore(false);
        }
    };

    if (loading) {
        return (
            <SafeAreaView className="flex-1 bg-gray-50 dark:bg-cyber-bg items-center justify-center">
                <LoadingMotif id="crowd-wave" label={t('profile.loadingUser', 'טוען שחקן…')} />
            </SafeAreaView>
        );
    }

    if (loadError && !profile) {
        return (
            <SafeAreaView className="flex-1 bg-gray-50 dark:bg-cyber-bg items-center justify-center px-6" testID="user-profile-error">
                <Text className="text-gray-600 dark:text-cyber-muted text-center">
                    {loadError === 'rateLimited'
                        ? t('profile.rateLimited', 'יותר מדי בקשות כרגע. חכו רגע ונסו שוב.')
                        : t('profile.failedToLoadProfile', 'Failed to load user profile.')}
                </Text>
                <TouchableOpacity onPress={loadUserData} accessibilityRole="button" className="mt-4 px-5 h-11 items-center justify-center bg-gray-200 dark:bg-cyber-border rounded-lg">
                    <Text className="text-gray-900 dark:text-cyber-text">{t('profile.retry', 'נסו שוב')}</Text>
                </TouchableOpacity>
            </SafeAreaView>
        );
    }

    if (!profile) {
        return (
            <SafeAreaView className="flex-1 bg-gray-50 dark:bg-cyber-bg items-center justify-center">
                <Text className="text-gray-500 dark:text-cyber-muted">{t('profile.userNotFound', 'User not found.')}</Text>
                <TouchableOpacity accessibilityRole="button" onPress={() => router.back()} className="mt-4 p-2 bg-gray-200 dark:bg-cyber-border rounded-lg">
                    <Text className="text-gray-900 dark:text-cyber-text">{t('common.back', 'חזרה')}</Text>
                </TouchableOpacity>
            </SafeAreaView>
        );
    }

    return (
        <SafeAreaView className="flex-1 bg-gray-50 dark:bg-cyber-bg" edges={['top', 'left', 'right']}>
            <View className="flex-row items-center p-4 border-b border-gray-200 dark:border-cyber-border bg-white dark:bg-cyber-card">
                <BackButton />
                <Text className="flex-1 text-center font-bold text-lg mr-10 text-gray-900 dark:text-cyber-text">{profile.name}</Text>
            </View>

            <ScrollView className="flex-1" contentContainerStyle={{ padding: 20 }}>
                <View className="items-center mb-6">
                    <SafeImage
                        source={{ uri: profile.imageUrl || `https://ui-avatars.com/api/?name=${encodeURIComponent(profile.name)}&size=200` }}
                        className="w-32 h-32 rounded-full mb-4 bg-gray-200 dark:bg-cyber-border"
                    />
                    <Text className="text-2xl font-bold text-gray-900 dark:text-cyber-text mb-1">{profile.name}</Text>

                    {/* Player rating aggregate */}
                    {profile.totalRatings && profile.totalRatings > 0 && profile.ratingAverage != null ? (
                        <View className="flex-row items-center justify-center mb-2">
                            <Text className="text-amber-500 text-lg mr-1">★</Text>
                            <Text className="text-gray-700 dark:text-cyber-text font-semibold">
                                {t('ratings.average', {
                                    score: profile.ratingAverage.toFixed(1),
                                    count: profile.totalRatings,
                                })}
                            </Text>
                        </View>
                    ) : (
                        <Text className="text-gray-400 dark:text-cyber-muted text-sm mb-2">{t('ratings.noRatings')}</Text>
                    )}

                    {profile.city && (
                        <View className="flex-row items-center">
                            <FontAwesome name="map-marker" size={16} color="#6b7280" className="mr-1" />
                            <Text className="text-gray-600 dark:text-cyber-muted text-base">{profile.city}</Text>
                        </View>
                    )}
                </View>

                {/* Social Actions */}
                <View className="items-center mb-8">
                    <View className="flex-row flex-wrap justify-center gap-3 mb-4">
                        {relationship === 'friends' && (
                            <TouchableOpacity accessibilityRole="button"
                                onPress={handleRemoveFriend}
                                disabled={actionLoading}
                                className="bg-red-50 dark:bg-red-950 px-6 py-3 rounded-xl border border-red-200 dark:border-red-900 flex-row items-center"
                            >
                                <FontAwesome name="user-times" size={16} color="#ef4444" style={{ marginRight: 8 }} />
                                <Text className="text-red-500 font-bold">{actionLoading ? '...' : t('profile.removeFriend', 'Remove Friend')}</Text>
                            </TouchableOpacity>
                        )}

                        {relationship === 'friends' && typeof id === 'string' && (
                            <MuteNotificationsButton targetType="USER" targetId={id} />
                        )}

                        {/* canAddFriend is false for an adult viewing a friends-only minor, and true for a minor viewing another minor. */}
                        {relationship === 'none' && profile.canAddFriend !== false && (
                            <TouchableOpacity accessibilityRole="button"
                                onPress={handleAddFriend}
                                disabled={actionLoading}
                                className="bg-brand px-6 py-3 rounded-xl flex-row items-center"
                            >
                                <FontAwesome name="user-plus" size={16} color="#ffffff" style={{ marginRight: 8 }} />
                                <Text className="text-white font-bold">{actionLoading ? '...' : t('profile.addFriend', 'Add Friend')}</Text>
                            </TouchableOpacity>
                        )}

                        {relationship === 'pending_outgoing' && (
                            <TouchableOpacity
                                disabled={true}
                                className="bg-gray-100 dark:bg-cyber-border px-6 py-3 rounded-xl border border-gray-300 dark:border-cyber-border flex-row items-center"
                            >
                                <FontAwesome name="clock-o" size={16} color="#6b7280" style={{ marginRight: 8 }} />
                                <Text className="text-gray-500 dark:text-cyber-muted font-bold">{t('profile.pendingSent', 'Request Sent')}</Text>
                            </TouchableOpacity>
                        )}

                        {relationship === 'pending_incoming' && (
                            <TouchableOpacity accessibilityRole="button"
                                onPress={handleAcceptRequest}
                                disabled={actionLoading}
                                className="bg-green-600 px-6 py-3 rounded-xl flex-row items-center"
                            >
                                <FontAwesome name="check" size={16} color="#ffffff" style={{ marginRight: 8 }} />
                                <Text className="text-white font-bold">{actionLoading ? '...' : t('profile.acceptRequest', 'Accept Request')}</Text>
                            </TouchableOpacity>
                        )}

                        {relationship !== 'self' && !isBlocked && profile.canMessage !== false && (
                            <TouchableOpacity accessibilityRole="button"
                                onPress={async () => {
                                    try {
                                        setActionLoading(true);
                                        const token = await getToken();
                                        if (!token) return;
                                        // Need to import chatsApi and navigate to chat room
                                        const { chatsApi } = require('../../src/services/api/chats');
                                        const res = await chatsApi.createPrivate(id, token);
                                        // navigate to the chat room
                                        router.push(`/chat/${res.chatId || res.id}`);
                                    } catch (err: any) {
                                        console.error('Error starting chat', err);
                                        if (err?.status === 403) {
                                            appAlert(t('common.error', 'Error'), t('privacy.messagesBlocked', 'This user only accepts messages from friends'));
                                        } else {
                                            appAlert(t('common.error', 'Error'), t('profile.failedToStartChat', 'Failed to start chat.'));
                                        }
                                    } finally {
                                        setActionLoading(false);
                                    }
                                }}
                                disabled={actionLoading}
                                className="bg-white dark:bg-cyber-card px-6 py-3 rounded-xl border border-brand-pale flex-row items-center shadow-sm"
                            >
                                <FontAwesome name="paper-plane" size={16} color="#059669" style={{ marginRight: 8 }} />
                                <Text className="text-brand dark:text-brand-light font-bold">{t('profile.sendMessage', 'Send Message')}</Text>
                            </TouchableOpacity>
                        )}
                    </View>
                    {relationship !== 'self' && (
                        <TouchableOpacity accessibilityRole="button" onPress={handleToggleBlock} disabled={actionLoading} className="flex-row items-center py-2">
                            <FontAwesome name="ban" size={14} color={isBlocked ? '#6b7280' : '#ef4444'} style={{ marginRight: 6 }} />
                            <Text className={isBlocked ? 'text-gray-600 dark:text-cyber-muted font-semibold' : 'text-red-500 font-semibold'}>
                                {isBlocked ? t('profile.unblock', 'בטל חסימה') : t('profile.block', 'חסימת משתמש')}
                            </Text>
                        </TouchableOpacity>
                    )}
                    {relationship !== 'self' && typeof id === 'string' && (
                        <ReportPlayerEntry testID="profile-report-player" target={{ id, name: profile.name ?? null, imageUrl: profile.imageUrl }} />
                    )}
                </View>


                {/* Additional Info */}
                <View className="bg-white dark:bg-cyber-card rounded-2xl p-5 shadow-sm border border-gray-100 dark:border-cyber-border">
                    <Text className="font-bold text-gray-900 dark:text-cyber-text text-lg mb-4">{t('profile.about', 'About')}</Text>
                    {profile.profileRestricted ? (
                        <Text className="text-gray-500 dark:text-cyber-muted">{t('profile.friendsOnly', 'הפרופיל הזה פתוח לחברים בלבד')}</Text>
                    ) : null}

                    {!profile.profileRestricted && profile.age ? (
                        <View className="flex-row items-center mb-3">
                            <View className="w-8 items-center"><FontAwesome name="birthday-cake" size={16} color="#9ca3af" /></View>
                            <Text className="text-gray-700 dark:text-cyber-text">{profile.age} {t('profile.yearsOld', 'years old')}</Text>
                        </View>
                    ) : null}

                    {!profile.profileRestricted && profile.gender ? (
                        <View className="flex-row items-center mb-3">
                            <View className="w-8 items-center"><FontAwesome name="user" size={16} color="#9ca3af" /></View>
                            <Text className="text-gray-700 dark:text-cyber-text">
                                {profile.gender === 'MALE'
                                    ? t('profile.male', 'גבר')
                                    : t('profile.female', 'אישה')}
                            </Text>
                        </View>
                    ) : null}

                    {!profile.profileRestricted && profile.sports && profile.sports.length > 0 && (
                        <View className="mt-4">
                            <Text className="font-bold text-gray-800 dark:text-cyber-text mb-2">{t('profile.favoriteSports', 'Favorite Sports')}</Text>
                            <View className="flex-row flex-wrap">
                                {profile.sports.map((sport, index) => (
                                    <View key={index} className="bg-brand-mist dark:bg-brand-ink px-3 py-1 rounded-full mr-2 mb-2 border border-brand-pale">
                                        <Text className="text-brand-dark dark:text-brand-light text-sm">
                                            {sport.name} {sport.position ? `- ${sport.position}` : ''}
                                        </Text>
                                    </View>
                                ))}
                            </View>
                        </View>
                    )}
                </View>

                {/* Groups (recurring series); absent when the user hides them */}
                {profile.groups && profile.groups.length > 0 && (
                    <View className="bg-white dark:bg-cyber-card rounded-2xl p-5 shadow-sm border border-gray-100 dark:border-cyber-border mt-4">
                        <Text className="font-bold text-gray-900 dark:text-cyber-text text-lg mb-3">{t('profile.groups', 'קבוצות')}</Text>
                        <View className="flex-row flex-wrap gap-2">
                            {profile.groups.map((g) => (
                                <TouchableOpacity accessibilityRole="button"
                                    key={g.id}
                                    onPress={() => router.push(`/series/${g.id}`)}
                                    className="bg-brand-mist dark:bg-brand-ink border border-brand-pale rounded-full px-3 py-1.5"
                                >
                                    <Text className="text-brand dark:text-brand-light font-bold text-sm">{g.title || g.fieldName}</Text>
                                </TouchableOpacity>
                            ))}
                        </View>
                    </View>
                )}

                {/* Friends (privacy-filtered) */}
                {profile.sections?.friends && profile.friends && (
                    <View className="bg-white dark:bg-cyber-card rounded-2xl p-5 shadow-sm border border-gray-100 dark:border-cyber-border mt-4">
                        <Text className="font-bold text-gray-900 dark:text-cyber-text text-lg mb-4">{t('privacy.friendsSection', 'Friends')}</Text>
                        {profile.friends.length === 0 ? (
                            <Text className="text-gray-400 dark:text-cyber-muted">{t('privacy.noFriends', 'No friends to show')}</Text>
                        ) : (
                            <ScrollView horizontal showsHorizontalScrollIndicator={false} nestedScrollEnabled>
                                {profile.friends.map((f) => (
                                    <TouchableOpacity accessibilityRole="button"
                                        key={f.id}
                                        onPress={() => router.push(`/user/${f.id}`)}
                                        className="items-center mr-4"
                                        style={{ width: 72 }}
                                    >
                                        <SafeImage
                                            source={{ uri: f.imageUrl || `https://ui-avatars.com/api/?name=${encodeURIComponent(f.name || 'U')}&size=100` }}
                                            className="w-14 h-14 rounded-full mb-1 bg-gray-200 dark:bg-cyber-border"
                                        />
                                        <Text className="text-gray-700 dark:text-cyber-text text-xs text-center" numberOfLines={1}>{f.name || t('game.user', 'משתמש')}</Text>
                                    </TouchableOpacity>
                                ))}
                            </ScrollView>
                        )}
                    </View>
                )}

                {/* Match stats: the card hides itself when the server says they are not visible */}
                {typeof id === 'string' && !profile.profileRestricted && <ProfileStats userId={id} />}

                {/* Match history (privacy-filtered) */}
                {profile.sections?.matchHistory && profile.matchHistory && (
                    <View className="bg-white dark:bg-cyber-card rounded-2xl p-5 shadow-sm border border-gray-100 dark:border-cyber-border mt-4">
                        <Text className="font-bold text-gray-900 dark:text-cyber-text text-lg mb-3">{t('privacy.matchHistory', 'Match History')}</Text>

                        {/* Sport stats chips — contextualized right above the match feed */}
                        {profile.sportStats && profile.sportStats.length > 0 && (
                            <View className="flex-row flex-wrap mb-4">
                                {profile.sportStats.map((s) => (
                                    <View key={s.sport} className="bg-brand-mist dark:bg-brand-ink px-3 py-1.5 rounded-full mr-2 mb-2 border border-brand-pale">
                                        <Text className="text-brand-dark dark:text-brand-light text-sm font-semibold">
                                            {(SPORT_EMOJI[s.sport] || '🏅')} {t(`sports.${s.sport.toLowerCase()}`, SPORT_MAPPING[s.sport] || s.sport)} · {s.count}
                                        </Text>
                                    </View>
                                ))}
                            </View>
                        )}

                        {matches.length === 0 ? (
                            <Text className="text-gray-400 dark:text-cyber-muted">{t('privacy.noMatches', 'No past matches')}</Text>
                        ) : (
                            matches.map((m) => {
                                const sportLabel = m.sport ? t(`sports.${m.sport.toLowerCase()}`, SPORT_MAPPING[m.sport] || m.sport) : '';
                                const emoji = m.sport ? SPORT_EMOJI[m.sport] || '🏅' : '🏅';
                                const meta = [`${emoji} ${sportLabel}`, m.date, m.time].filter(Boolean).join(' · ');
                                return (
                                    <TouchableOpacity accessibilityRole="button"
                                        key={m.id}
                                        onPress={() => router.push(`/game/${m.id}`)}
                                        className="flex-row items-center py-3 border-b border-gray-50 dark:border-cyber-border"
                                    >
                                        <FontAwesome name="soccer-ball-o" size={18} color="#059669" style={{ marginRight: 12 }} />
                                        <View className="flex-1">
                                            <Text className="text-gray-800 dark:text-cyber-text font-medium">{m.title || sportLabel || t('search.game', 'משחק')}</Text>
                                            <Text className="text-gray-500 dark:text-cyber-muted text-xs mt-0.5">{meta}</Text>
                                        </View>
                                        <MatchResultBadge gameId={m.id} result={m.result} sport={m.sport} compact />
                                    </TouchableOpacity>
                                );
                            })
                        )}

                        {hasMore && (
                            <TouchableOpacity accessibilityRole="button"
                                onPress={handleLoadMore}
                                disabled={loadingMore}
                                className="mt-4 py-3 rounded-xl border border-brand-pale bg-brand-mist dark:bg-brand-ink items-center flex-row justify-center"
                            >
                                {loadingMore ? (
                                    <ActivityIndicator size="small" color="#059669" />
                                ) : (
                                    <>
                                        <FontAwesome name="chevron-down" size={13} color="#059669" style={{ marginRight: 8 }} />
                                        <Text className="text-brand dark:text-brand-light font-bold">{t('privacy.loadMore', 'Load more games')}</Text>
                                    </>
                                )}
                            </TouchableOpacity>
                        )}
                    </View>
                )}

            </ScrollView>
        </SafeAreaView>
    );
}
