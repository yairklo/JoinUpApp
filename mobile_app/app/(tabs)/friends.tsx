import { View, Text, TouchableOpacity, ScrollView, Alert, RefreshControl } from 'react-native';
import React, { useEffect, useState, useCallback } from 'react';
import { useUser, useAuth } from '@clerk/clerk-expo';
import { useRouter } from 'expo-router';
import { usersApi } from '../../src/services/api/users';
import FontAwesome from '@expo/vector-icons/FontAwesome';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import LoadingMotif from '@/components/loading/LoadingMotif';
import PlayerSearch from '@/components/PlayerSearch';
import SafeImage from '@/components/SafeImage';
import { appAlert } from '@/i18n/appAlert';

export default function FriendsScreen() {
    const { t } = useTranslation();
    const { user } = useUser();
    const { getToken } = useAuth();
    const router = useRouter();

    const [friends, setFriends] = useState<any[]>([]);
    const [incomingRequests, setIncomingRequests] = useState<any[]>([]);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);

    const loadSocialData = async () => {
        if (!user?.id) return;
        try {
            const token = await getToken();
            if (token) {
                const [friendsData, incomingData] = await Promise.all([
                    usersApi.getFriends(user.id, token),
                    usersApi.getIncomingRequests(user.id, token)
                ]);
                setFriends(friendsData);
                setIncomingRequests(incomingData);
            }
        } catch (err) {
            console.error("Failed to load social data", err);
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    };

    useEffect(() => {
        loadSocialData();
    }, [user?.id]);

    const onRefresh = useCallback(() => {
        setRefreshing(true);
        loadSocialData();
    }, [user?.id]);

    const handleAcceptRequest = async (requestId: string) => {
        try {
            const token = await getToken();
            if (token) {
                await usersApi.acceptFriendRequest(requestId, token);
                loadSocialData();
            }
        } catch (err) {
            appAlert(t('common.error', 'שגיאה'), t('profile.failedToAccept', 'Failed to accept request'));
        }
    };

    const handleDeclineRequest = async (requestId: string) => {
        try {
            const token = await getToken();
            if (token) {
                await usersApi.declineFriendRequest(requestId, token);
                loadSocialData();
            }
        } catch (err) {
            appAlert(t('common.error', 'שגיאה'), t('profile.failedToDecline', 'Failed to decline request'));
        }
    };

    const handleRemoveFriend = async (friendId: string) => {
        Alert.alert(
            t('friends.removeFriendConfirmTitle', 'הסרת חבר'),
            t('friends.removeFriendConfirmDesc', 'האם אתה בטוח שברצונך להסיר חבר זה?'),
            [
                { text: t('common.cancel', 'ביטול'), style: 'cancel' },
                {
                    text: t('friends.remove', 'הסר'),
                    style: 'destructive',
                    onPress: async () => {
                        try {
                            const token = await getToken();
                            if (token) {
                                await usersApi.removeFriend(user!.id, friendId, token);
                                loadSocialData();
                            }
                        } catch (err) {
                            appAlert(t('common.error', 'שגיאה'), t('profile.failedToRemove', 'Failed to remove friend'));
                        }
                    }
                }
            ]
        );
    };

    if (loading && !refreshing) {
        return (
            <SafeAreaView className="flex-1 bg-gray-50 dark:bg-cyber-bg items-center justify-center">
                <LoadingMotif id="crowd-wave" label={t('friends.loadingFriends', 'טוען חברים…')} />
            </SafeAreaView>
        );
    }

    return (
        <SafeAreaView className="flex-1 bg-gray-50 dark:bg-cyber-bg" edges={['bottom']}>
            <ScrollView
                className="flex-1 mt-2"
                contentContainerStyle={{ paddingBottom: 40 }}
                refreshControl={
                    <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#059669" />
                }
            >
                {/* Player Search -- inline, was a button linking out to its own screen */}
                <PlayerSearch />

                {/* Incoming Requests */}
                {incomingRequests.length > 0 && (
                    <View className="bg-white dark:bg-cyber-card rounded-2xl p-4 shadow-sm border border-gray-100 dark:border-cyber-border mx-4 mb-4">
                        <Text className="font-extrabold text-gray-900 dark:text-cyber-text mb-3 flex-row items-center text-right">
                            <FontAwesome name="bell" size={16} color="#eab308" style={{ marginRight: 6 }} />
                            {' '}{t('friends.incomingRequests', 'בקשות חברות נכנסות')} ({incomingRequests.length})
                        </Text>
                        {incomingRequests.map(req => (
                            <View key={req.id} className="flex-row items-center justify-between py-2 border-b border-gray-50 dark:border-cyber-border last:border-b-0">
                                <TouchableOpacity accessibilityRole="button" onPress={() => router.push(`/user/${req.requester.id}`)} className="flex-row items-center flex-1">
                                    <SafeImage
                                        source={{ uri: req.requester.imageUrl || `https://ui-avatars.com/api/?name=${encodeURIComponent(req.requester.name)}` }}
                                        className="w-10 h-10 rounded-full bg-gray-200 dark:bg-cyber-border mr-3"
                                    />
                                    <Text className="text-sm font-bold text-gray-800 dark:text-cyber-text" numberOfLines={1}>{req.requester.name}</Text>
                                </TouchableOpacity>
                                <View className="flex-row items-center ml-2">
                                    <TouchableOpacity
                                        onPress={() => handleAcceptRequest(req.id)}
                                        accessibilityRole="button"
                                        accessibilityLabel={t('friends.acceptRequest', 'אשר בקשת חברות')}
                                        className="bg-green-100 p-2 rounded-full mr-2"
                                    >
                                        <FontAwesome name="check" size={16} color="#16a34a" />
                                    </TouchableOpacity>
                                    <TouchableOpacity
                                        onPress={() => handleDeclineRequest(req.id)}
                                        accessibilityRole="button"
                                        accessibilityLabel={t('friends.declineRequest', 'דחה בקשת חברות')}
                                        className="bg-red-100 p-2 rounded-full"
                                    >
                                        <FontAwesome name="times" size={16} color="#dc2626" />
                                    </TouchableOpacity>
                                </View>
                            </View>
                        ))}
                    </View>
                )}

                {/* Friends List */}
                <View className="bg-white dark:bg-cyber-card rounded-2xl p-4 shadow-sm border border-gray-100 dark:border-cyber-border mx-4">
                    <Text className="font-extrabold text-gray-900 dark:text-cyber-text mb-4 flex-row items-center text-right">
                        <FontAwesome name="users" size={16} color="#059669" style={{ marginRight: 6 }} />
                        {' '}{t('friends.myFriends', 'החברים שלי')} ({friends.length})
                    </Text>
                    {friends.length === 0 ? (
                        <View className="items-center py-6">
                            <FontAwesome name="users" size={36} color="#d1d5db" />
                            <Text className="text-gray-400 dark:text-cyber-muted mt-2 text-center text-sm leading-5">
                                {t('friends.noFriends', 'עדיין אין לך חברים ברשת.')}
                            </Text>
                        </View>
                    ) : (
                        friends.map(friend => (
                            <View key={friend.id} className="flex-row items-center justify-between py-2 border-b border-gray-50 dark:border-cyber-border last:border-b-0">
                                <TouchableOpacity accessibilityRole="button" onPress={() => router.push(`/user/${friend.id}`)} className="flex-row items-center flex-1">
                                    <SafeImage
                                        source={{ uri: friend.imageUrl || `https://ui-avatars.com/api/?name=${encodeURIComponent(friend.name)}` }}
                                        className="w-10 h-10 rounded-full bg-gray-200 dark:bg-cyber-border mr-3"
                                    />
                                    <Text className="text-sm font-bold text-gray-800 dark:text-cyber-text" numberOfLines={1}>{friend.name}</Text>
                                </TouchableOpacity>
                                <TouchableOpacity accessibilityRole="button"
                                    onPress={() => handleRemoveFriend(friend.id)}
                                    className="bg-red-50 dark:bg-red-950 px-3 py-1.5 rounded-lg border border-red-100 dark:border-red-900"
                                >
                                    <Text className="text-xs text-red-600 dark:text-red-400 font-bold">{t('friends.remove', 'הסר')}</Text>
                                </TouchableOpacity>
                            </View>
                        ))
                    )}
                </View>
            </ScrollView>
        </SafeAreaView>
    );
}
