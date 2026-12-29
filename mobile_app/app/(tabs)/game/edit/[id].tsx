import { View, Text, TextInput, ScrollView, TouchableOpacity, Switch, Alert, ActivityIndicator, Modal } from 'react-native';
import React, { useState, useEffect } from 'react';
import { useRouter, Stack, useLocalSearchParams } from 'expo-router';
import { useAuth, useUser } from '@clerk/clerk-expo';
import { useSignedOutSinceMount } from '@/hooks/useAuthTokenRef';
import { gamesApi, fieldsApi, usersApi } from '@/services/api';
import LoadingMotif from '@/components/loading/LoadingMotif';
import FontAwesome from '@expo/vector-icons/FontAwesome';
import DateTimePicker from '@react-native-community/datetimepicker';
import { Game, FriendsOnlyLinkPolicy } from '@/types/game';
import FriendsOnlyLinkPolicyPicker from '@/components/FriendsOnlyLinkPolicyPicker';
import { useTranslation } from 'react-i18next';
import { jerusalemInstantToPickerDate, pickerToJerusalemUTC } from '@/utils/timezone';
import { SPORT_MAPPING } from '@/utils/sports';

import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import BackButton from '@/components/ui/BackButton';
import SafeImage from '@/components/SafeImage';
import { appAlert } from '@/i18n/appAlert';
import { formatDate, formatTimeOfDay } from '@/utils/dateLocale';
import DurationPickerModal from '@/components/DurationPickerModal';
import { formatDurationHM, parseDecimalInput } from '@/utils/gameFormInput';

interface ScrollSelectionModalProps<T> {
    visible: boolean;
    onClose: () => void;
    title: string;
    options: { label: string; value: T }[];
    selectedValue: T;
    onSelect: (value: T) => void;
}

function ScrollSelectionModal<T>({ visible, onClose, title, options, selectedValue, onSelect }: ScrollSelectionModalProps<T>) {
    const { t, i18n } = useTranslation();
    const insets = useSafeAreaInsets();
    const isRtl = i18n.language === 'he';
    return (
        <Modal visible={visible} animationType="slide" transparent={true} onRequestClose={onClose}>
            <View className="flex-1 justify-end bg-black/50">
                <View className="bg-white dark:bg-cyber-card rounded-t-3xl p-6 h-[40%]" style={{ paddingBottom: insets.bottom + 24 }}>
                    <View className={`flex-row justify-between items-center mb-4 ${isRtl ? 'flex-row-reverse' : ''}`}>
                        <Text className="text-lg font-bold text-gray-800 dark:text-cyber-text">{title}</Text>
                        <TouchableOpacity accessibilityRole="button" onPress={onClose}>
                            <Text className="text-brand dark:text-brand-light font-bold">{t('common.confirm', 'אישור')}</Text>
                        </TouchableOpacity>
                    </View>
                    <ScrollView className="flex-1">
                        {options.map((opt, idx) => {
                            const isSelected = opt.value === selectedValue;
                            return (
                                <TouchableOpacity accessibilityRole="button"
                                    key={idx}
                                    onPress={() => onSelect(opt.value)}
                                    className={`py-3 px-4 rounded-xl mb-1 flex-row justify-between items-center ${isSelected ? 'bg-brand-mist dark:bg-brand-ink' : ''} ${isRtl ? 'flex-row-reverse' : ''}`}
                                >
                                    <Text className={`text-base ${isSelected ? 'text-brand-dark dark:text-brand-light font-bold' : 'text-gray-700 dark:text-cyber-text'}`}>{opt.label}</Text>
                                    {isSelected && <FontAwesome name="check" size={16} color="#059669" />}
                                </TouchableOpacity>
                            );
                        })}
                    </ScrollView>
                </View>
            </View>
        </Modal>
    );
}

const getPriceOptions = (t: any) => [
    { label: t('game.free', 'Free'), value: "0" },
    { label: "10 ₪", value: "10" },
    { label: "15 ₪", value: "15" },
    { label: "20 ₪", value: "20" },
    { label: "25 ₪", value: "25" },
    { label: "30 ₪", value: "30" },
    { label: "40 ₪", value: "40" },
    { label: "50 ₪", value: "50" },
    { label: "60 ₪", value: "60" },
    { label: "75 ₪", value: "75" },
    { label: "100 ₪", value: "100" }
];

const getMaxPlayersOptions = () => Array.from({ length: 39 }, (_, i) => ({ label: String(i + 2), value: String(i + 2) }));
const getTeamSizeOptions = (t: any) => [
    { label: t('editGame.none', 'None'), value: "" },
    ...Array.from({ length: 20 }, (_, i) => {
        const size = i + 1;
        return {
            label: `${size} x ${size} (${size * 2} ${t('editGame.players', 'players')})`,
            value: String(size)
        };
    })
];

export default function EditGameScreen() {
    const { id } = useLocalSearchParams<{ id: string }>();
    const { getToken } = useAuth();
    const signedOutSinceMount = useSignedOutSinceMount();
    const router = useRouter();
    const { t, i18n } = useTranslation();
    const isRtl = i18n.language === 'he';
    const insets = useSafeAreaInsets();

    const [loading, setLoading] = useState(true);
    const [submitting, setSubmitting] = useState(false);
    const [game, setGame] = useState<Game | null>(null);

    // Form State
    const [sport, setSport] = useState('SOCCER');
    const [title, setTitle] = useState('');
    const [duration, setDuration] = useState('1');
    const [teamSize, setTeamSize] = useState('');
    const [date, setDate] = useState(new Date());
    const [time, setTime] = useState(new Date());
    const [maxPlayers, setMaxPlayers] = useState('14');
    const [price, setPrice] = useState('0');
    const [description, setDescription] = useState('');
    const [welcomeMessage, setWelcomeMessage] = useState('');
    // Members vs guests (group games only)
    const [isSeriesGame, setIsSeriesGame] = useState(false);
    const [membersOnlyPriority, setMembersOnlyPriority] = useState(false);
    const [guestHours, setGuestHours] = useState('');
    const [guestPrice, setGuestPrice] = useState('');
    const [guestDescription, setGuestDescription] = useState('');
    const [guestWelcomeMessage, setGuestWelcomeMessage] = useState('');
    const [isPrivate, setIsPrivate] = useState(false);
    const [friendsOnlyLinkPolicy, setFriendsOnlyLinkPolicy] = useState<FriendsOnlyLinkPolicy>('REQUEST_TO_JOIN');
    const [requiresApproval, setRequiresApproval] = useState(false);

    // Location / field selection (same mechanism as create)
    const [cities, setCities] = useState<string[]>([]);
    const [fields, setFields] = useState<any[]>([]);
    const [selectedCity, setSelectedCity] = useState<string | null>(null);
    const [selectedField, setSelectedField] = useState<any>(null);
    const [newFieldMode, setNewFieldMode] = useState(false);
    const [newFieldName, setNewFieldName] = useState('');
    const [newFieldLocation, setNewFieldLocation] = useState('');

    // Advanced Options State
    const [makePublicLater, setMakePublicLater] = useState(false);
    const [publicDate, setPublicDate] = useState(new Date());
    const [publicTime, setPublicTime] = useState(new Date());

    const [lotteryEnabled, setLotteryEnabled] = useState(false);
    const [lotteryDate, setLotteryDate] = useState(new Date());
    const [lotteryTime, setLotteryTime] = useState(new Date());
    const [organizerInLottery, setOrganizerInLottery] = useState(false);

    const [futureRegistration, setFutureRegistration] = useState(false);
    const [futureRegDate, setFutureRegDate] = useState(new Date());
    const [futureRegTime, setFutureRegTime] = useState(new Date());

    const [showAdvanced, setShowAdvanced] = useState(false);
    const [activePicker, setActivePicker] = useState<string | null>(null);

    // Pickers visibility
    const [showDatePicker, setShowDatePicker] = useState(false);
    const [showTimePicker, setShowTimePicker] = useState(false);
    const [showMaxPlayersPicker, setShowMaxPlayersPicker] = useState(false);
    const [showTeamSizePicker, setShowTeamSizePicker] = useState(false);
    const [showDurationPicker, setShowDurationPicker] = useState(false);
    const [showPricePicker, setShowPricePicker] = useState(false);

    // Clerk & Roster/Friends States
    const { user } = useUser();
    const [friends, setFriends] = useState<any[]>([]);
    const [searchFriendQuery, setSearchFriendQuery] = useState('');
    const [invitedParticipantIds, setInvitedParticipantIds] = useState<string[]>([]);
    const [addingFriends, setAddingFriends] = useState(false);

    const isOrganizer = game ? game.organizerId === user?.id : false;
    const isManager = game ? game.managers?.some((m: any) => m.id === user?.id) : false;
    const canManage = isOrganizer || isManager;

    useEffect(() => {
        fetchGame();
        loadFields();
    }, [id]);

    const loadFields = async () => {
        try {
            const cityList = await fieldsApi.getCities();
            setCities(cityList || []);
            if (cityList?.length) {
                setSelectedCity((prev) => prev || cityList[0]);
            }
        } catch (error) {
            console.error('Failed to load fields', error);
        }
    };

    // Fetch just the selected city's fields (bounded) instead of the entire
    // ~900+ row table, refetching whenever the city changes.
    useEffect(() => {
        if (!selectedCity) return;
        let ignore = false;
        (async () => {
            try {
                const page = await fieldsApi.getPage({ take: 200, skip: 0, city: selectedCity });
                if (ignore) return;
                setFields((prev) => {
                    const list = [...page.items];
                    // Keep any currently selected / prefilled venue that isn't in this city's list
                    for (const existing of prev) {
                        if (existing?.id && !list.some((f: any) => f.id === existing.id)) {
                            list.unshift(existing);
                        }
                    }
                    return list;
                });
            } catch (error) {
                console.error('Failed to load fields for city', error);
            }
        })();
        return () => { ignore = true; };
    }, [selectedCity]);

    const fetchGame = async () => {
        try {
            const token = await getToken();
            const data = await gamesApi.getById(id, token || undefined);
            setGame(data); // keep ref
            loadFriends(data);

            // Populate form safely using local components
            const [y, m_part, d_part] = data.date.split('-').map(Number);
            const localDate = new Date();
            localDate.setFullYear(y, m_part - 1, d_part);
            setDate(localDate);

            const [hours, minutes] = data.time.split(':').map(Number);
            const timeObj = new Date();
            timeObj.setHours(hours, minutes, 0, 0);
            setTime(timeObj);

            setSport(data.sport || 'SOCCER');
            setTitle(data.title || '');
            setDuration(data.duration?.toString() || '1');
            setTeamSize(data.teamSize?.toString() || '');
            setMaxPlayers(data.maxPlayers.toString());
            setPrice(data.price?.toString() || '0');
            setDescription(data.description || '');
            setWelcomeMessage(data.welcomeMessage || '');
            setIsSeriesGame(!!data.seriesId);
            setMembersOnlyPriority(!!data.membersOnlyPriority);
            setGuestHours(data.guestRegistrationOpensAt && data.start
                ? String(Math.round(((new Date(data.start).getTime() - new Date(data.guestRegistrationOpensAt).getTime()) / 3600000) * 2) / 2)
                : '');
            setGuestPrice(data.guestPrice != null ? String(data.guestPrice) : '');
            setGuestDescription(data.guestDescription || '');
            setGuestWelcomeMessage(data.guestWelcomeMessage || '');
            setIsPrivate(data.isFriendsOnly || false);
            setFriendsOnlyLinkPolicy(data.friendsOnlyLinkPolicy === 'BLOCKED' ? 'BLOCKED' : 'REQUEST_TO_JOIN');
            setRequiresApproval(data.joinPolicy === 'REQUIRES_APPROVAL');

            // Advanced Options
            setFutureRegistration(!!data.registrationOpensAt);
            if (data.registrationOpensAt) {
                setFutureRegDate(jerusalemInstantToPickerDate(data.registrationOpensAt));
                setFutureRegTime(jerusalemInstantToPickerDate(data.registrationOpensAt));
            }
            setLotteryEnabled(data.lotteryEnabled || false);
            if (data.lotteryAt) {
                setLotteryDate(jerusalemInstantToPickerDate(data.lotteryAt));
                setLotteryTime(jerusalemInstantToPickerDate(data.lotteryAt));
            }
            setOrganizerInLottery(data.organizerInLottery || false);
            setMakePublicLater(!!data.friendsOnlyUntil);
            if (data.friendsOnlyUntil) {
                setPublicDate(jerusalemInstantToPickerDate(data.friendsOnlyUntil));
                setPublicTime(jerusalemInstantToPickerDate(data.friendsOnlyUntil));
            }

            // Prefill current venue
            if (data.fieldId) {
                const current = {
                    id: data.fieldId,
                    name: data.fieldName,
                    location: data.fieldLocation,
                    city: data.city || null,
                };
                setSelectedField(current);
                setFields((prev) =>
                    prev.some((f) => f.id === data.fieldId) ? prev : [current, ...prev]
                );
                if (data.city) setSelectedCity(data.city);
            }
            setNewFieldMode(false);
            setNewFieldName('');
            setNewFieldLocation('');

        } catch (error) {
            if (signedOutSinceMount()) return;
            console.error("Failed to load game", error);
            appAlert(t('editGame.error', 'Error'), t('editGame.loadError', 'Failed to load game details'));
            router.back();
        } finally {
            setLoading(false);
        }
    };

    const loadFriends = async (currentGame: Game) => {
        try {
            const token = await getToken();
            if (user?.id && token) {
                const list = await usersApi.getFriends(user.id, token);
                if (currentGame && currentGame.participants) {
                    const existingIds = new Set(currentGame.participants.map((p: any) => p.id));
                    setFriends((list || []).filter((f: any) => !existingIds.has(f.id)));
                } else {
                    setFriends(list || []);
                }
            }
        } catch (error) {
            console.error("Failed to load friends", error);
        }
    };

    const handleAddFriends = async () => {
        if (invitedParticipantIds.length === 0) return;
        setAddingFriends(true);
        try {
            const token = await getToken();
            if (!token) return;
            for (const friendId of invitedParticipantIds) {
                await gamesApi.addParticipant(id, friendId, token);
            }
            setInvitedParticipantIds([]);
            setSearchFriendQuery('');
            appAlert(t('common.success', 'הצלחה'), t('editGame.friendsAdded', 'החברים נוספו למשחק בהצלחה!'));
            await fetchGame();
        } catch (error) {
            console.error("Failed to add friends to game", error);
            appAlert(t('common.error', 'שגיאה'), t('editGame.addFriendsFailed', 'הוספת חברים נכשלה. אנא נסה שנית.'));
        } finally {
            setAddingFriends(false);
        }
    };

    const handleRemovePlayer = async (userId: string) => {
        try {
            const token = await getToken();
            if (!token) return;
            await gamesApi.removeParticipant(id, userId, token);
            appAlert(t('common.success', 'הצלחה'), t('editGame.playerRemoved', 'השחקן הוסר מהמשחק בהצלחה!'));
            await fetchGame();
        } catch (error) {
            console.error("Failed to remove participant", error);
            appAlert(t('common.error', 'שגיאה'), t('editGame.removePlayerFailed', 'הסרת שחקן נכשלה.'));
        }
    };

    const handleAssignManager = async (userId: string) => {
        try {
            const token = await getToken();
            if (!token) return;
            await gamesApi.assignRole(id, { userId, role: 'MANAGER' }, token);
            appAlert(t('common.success', 'הצלחה'), t('editGame.managerAssigned', 'מונה למנהל משחק בהצלחה!'));
            await fetchGame();
        } catch (error) {
            console.error("Failed to assign manager role", error);
            appAlert(t('common.error', 'שגיאה'), t('editGame.assignManagerFailed', 'מינוי למנהל נכשל.'));
        }
    };

    const handleRemoveManager = async (userId: string) => {
        try {
            const token = await getToken();
            if (!token) return;
            // The backend removeRole removes all roles. For now, since MANAGER is the only GameRole we use, this is fine.
            await gamesApi.removeRole(id, userId, token);
            appAlert(t('common.success', 'הצלחה'), t('editGame.managerRemoved', 'הוסרו הרשאות ניהול בהצלחה!'));
            await fetchGame();
        } catch (error) {
            console.error("Failed to remove manager role", error);
            appAlert(t('common.error', 'שגיאה'), t('editGame.removeManagerFailed', 'הסרת מנהל נכשלה.'));
        }
    };

    const handleToggleCaptain = async (userId: string, isCaptain: boolean) => {
        try {
            const token = await getToken();
            if (!token) return;
            await gamesApi.setCaptain(id, userId, isCaptain, token);
            appAlert(
                t('common.success', 'הצלחה'),
                isCaptain
                    ? t('editGame.captainAssigned', 'מונה לקפטן קבוצה בהצלחה!')
                    : t('editGame.captainRemoved', 'הוסר מקפטן קבוצה בהצלחה!')
            );
            await fetchGame();
        } catch (error) {
            console.error("Failed to set captain", error);
            appAlert(t('common.error', 'שגיאה'), t('editGame.updateCaptainFailed', 'עדכון קפטן נכשל.'));
        }
    };

    const handleRosterOptions = (p: any) => {
        const isTargetMgr = game?.managers?.some((m: any) => m.id === p.id && (m.role === 'MANAGER' || m.role === 'MODERATOR'));
        const isTargetCaptain = p.isCaptain;

        Alert.alert(
            p.name || t('game.player', 'שחקן'),
            t('editGame.choosePlayerAction', 'בחר פעולה עבור שחקן זה:'),
            [
                {
                    text: isTargetMgr
                        ? t('editGame.removeManagerRole', 'הסר הרשאות ניהול משחק')
                        : t('editGame.assignManagerRole', 'מנה למנהל משחק'),
                    onPress: () => isTargetMgr ? handleRemoveManager(p.id) : handleAssignManager(p.id)
                },
                {
                    text: isTargetCaptain
                        ? t('editGame.removeCaptainRole', 'הסר מקפטן קבוצה (בוחר)')
                        : t('editGame.assignCaptainRole', 'מנה לקפטן קבוצה (בוחר)'),
                    onPress: () => handleToggleCaptain(p.id, !isTargetCaptain)
                },
                {
                    text: t('editGame.removeFromGame', 'הסר מהמשחק'),
                    style: 'destructive',
                    onPress: () => {
                        Alert.alert(
                            t('editGame.confirmRemovePlayerTitle', 'אישור הסרה'),
                            t('editGame.confirmRemovePlayerMessage', { name: p.name || t('game.player', 'שחקן'), defaultValue: `האם אתה בטוח שברצונך להסיר את ${p.name || t('editGame.playerFallback', 'שחקן')} מהמשחק?` }),
                            [
                                { text: t('common.cancel', 'ביטול'), style: 'cancel' },
                                { text: t('editGame.removeFromGame', 'הסר'), style: 'destructive', onPress: () => handleRemovePlayer(p.id) }
                            ]
                        );
                    }
                },
                {
                    text: t('common.cancel', 'ביטול'),
                    style: 'cancel'
                }
            ]
        );
    };

    const handleSubmit = async () => {
        if (!newFieldMode && !selectedField?.id) {
            appAlert(t('editGame.error', 'Error'), t('editGame.mustSelectField', 'אנא בחר מגרש או הוסף מגרש חדש'));
            return;
        }
        if (newFieldMode && (!newFieldName.trim() || !newFieldLocation.trim())) {
            appAlert(t('editGame.error', 'Error'), t('editGame.mustFillFieldNameAndLocation', 'יש למלא שם מגרש וכתובת'));
            return;
        }
        // Don't silently save "no guest window" for text that isn't a number ("abc", "1.2.3").
        if (isSeriesGame && membersOnlyPriority && guestHours.trim() !== '' && parseDecimalInput(guestHours) === null) {
            appAlert(t('editGame.error', 'Error'), t('editGame.guestHoursInvalid', 'שעות פתיחה לאורחים חייבות להיות מספר חיובי'));
            return;
        }

        setSubmitting(true);
        try {
            const token = await getToken();
            if (!token) return;

            // Picker fields hold Jerusalem wall-clock in their local getters; convert to a real UTC instant
            const start = pickerToJerusalemUTC(date, time).toISOString();

            let registrationOpensAt = null;
            if (futureRegistration) {
                registrationOpensAt = pickerToJerusalemUTC(futureRegDate, futureRegTime).toISOString();
            }

            let friendsOnlyUntil = null;
            if (isPrivate && makePublicLater) {
                friendsOnlyUntil = pickerToJerusalemUTC(publicDate, publicTime).toISOString();
            }

            let lotteryAt = null;
            if (lotteryEnabled) {
                lotteryAt = pickerToJerusalemUTC(lotteryDate, lotteryTime).toISOString();
            }

            // "1,5" and "1.5" both mean an hour and a half; keypads in a Hebrew locale may only offer ",".
            const guestHoursValue = parseDecimalInput(guestHours);

            // Construct payload matching UpdateGameDTO
            const payload = {
                start,
                maxPlayers: parseInt(maxPlayers),
                price: parseInt(price),
                description,
                welcomeMessage,
                ...(isSeriesGame
                    ? {
                        membersOnlyPriority,
                        guestRegistrationOpensAt: membersOnlyPriority && guestHoursValue !== null
                            ? new Date(new Date(start).getTime() - guestHoursValue * 3600000).toISOString()
                            : null,
                        guestPrice: guestPrice.trim() === '' ? null : parseInt(guestPrice, 10),
                        guestDescription: guestDescription || null,
                        guestWelcomeMessage: guestWelcomeMessage || null,
                    }
                    : {}),
                isFriendsOnly: isPrivate,
                friendsOnlyLinkPolicy,
                joinPolicy: (requiresApproval ? 'REQUIRES_APPROVAL' : 'INSTANT') as 'REQUIRES_APPROVAL' | 'INSTANT',
                title: title || undefined,
                sport,
                duration: parseFloat(duration) || 1,
                teamSize: teamSize ? parseInt(teamSize) : null,
                registrationOpensAt: futureRegistration ? registrationOpensAt : null,
                friendsOnlyUntil: (isPrivate && makePublicLater) ? friendsOnlyUntil : null,
                lotteryEnabled,
                lotteryAt: lotteryEnabled ? lotteryAt : null,
                organizerInLottery: lotteryEnabled ? organizerInLottery : false,
                ...(newFieldMode
                    ? {
                        fieldId: '',
                        newField: {
                            name: newFieldName.trim(),
                            location: newFieldLocation.trim(),
                            type: 'open' as const,
                        },
                    }
                    : { fieldId: selectedField.id }),
            };

            await gamesApi.update(id, payload, token);

            Alert.alert(t('editGame.success', 'Success'), t('editGame.updateSuccess', 'Game updated successfully!'), [
                { text: t('editGame.ok', 'OK'), onPress: () => router.back() }
            ]);
        } catch (error: any) {
            console.error("Update game failed", error);
            appAlert(t('editGame.error', 'Error'), error.response?.data?.error || t('editGame.updateFailed', 'Failed to update game'));
        } finally {
            setSubmitting(false);
        }
    };

    const handleAdvancedDateChange = (event: any, selectedDate?: Date) => {
        if (!selectedDate) {
            setActivePicker(null);
            return;
        }
        switch (activePicker) {
            case 'publicDate': setPublicDate(selectedDate); break;
            case 'publicTime': setPublicTime(selectedDate); break;
            case 'lotteryDate': setLotteryDate(selectedDate); break;
            case 'lotteryTime': setLotteryTime(selectedDate); break;
            case 'futureRegDate': setFutureRegDate(selectedDate); break;
            case 'futureRegTime': setFutureRegTime(selectedDate); break;
        }
        setActivePicker(null);
    };

    const onDateChange = (event: any, selectedDate?: Date) => {
        setShowDatePicker(false);
        if (selectedDate) setDate(selectedDate);
    };

    const onTimeChange = (event: any, selectedTime?: Date) => {
        setShowTimePicker(false);
        if (selectedTime) setTime(selectedTime);
    };

    if (loading) {
        return (
            <SafeAreaView className="flex-1 justify-center items-center bg-white dark:bg-cyber-card">
                <LoadingMotif id="pin-drop" label={t('editGame.loadingEdit', 'טוען עריכת משחק…')} />
            </SafeAreaView>
        );
    }

    return (
        <SafeAreaView edges={['top']} className="flex-1 bg-gray-50 dark:bg-cyber-bg">
            <Stack.Screen options={{ headerShown: false }} />
            
            <View className={`flex-row items-center px-4 py-3 bg-white dark:bg-cyber-card border-b border-gray-100 dark:border-cyber-border ${isRtl ? 'flex-row-reverse' : ''}`}>
                <BackButton className={isRtl ? 'ml-3' : 'mr-3'} />
                <Text className={`text-xl font-bold text-gray-900 dark:text-cyber-text flex-1 ${isRtl ? 'text-right' : 'text-left'}`}>{t('editGame.title', 'Edit Game')}</Text>
            </View>

            <ScrollView
                className="flex-1 p-4"
                contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 16) + 48 }}
            >

                {/* Sport Selection */}
                <View className="bg-white dark:bg-cyber-card p-4 rounded-xl mb-4 shadow-sm">
                    <Text className={`text-lg font-bold mb-2 text-gray-800 dark:text-cyber-text ${isRtl ? 'text-right' : 'text-left'}`}>{t('newGame.sport')}</Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} className={`flex-row ${isRtl ? 'flex-row-reverse' : ''}`}>
                        {Object.keys(SPORT_MAPPING).map(s => {
                            const isSelected = sport === s;
                            return (
                                <TouchableOpacity accessibilityRole="button"
                                    key={s}
                                    onPress={() => setSport(s)}
                                    className={`px-4 py-2 rounded-full mr-2 border ${isSelected ? 'bg-brand border-brand' : 'bg-white dark:bg-cyber-card border-gray-300 dark:border-cyber-border'}`}
                                >
                                    <Text className={`${isSelected ? 'text-white' : 'text-gray-700 dark:text-cyber-text'} font-medium`}>
                                        {SPORT_MAPPING[s]}
                                    </Text>
                                </TouchableOpacity>
                            );
                        })}
                    </ScrollView>
                </View>

                {/* Title */}
                <View className="bg-white dark:bg-cyber-card p-4 rounded-xl mb-4 shadow-sm">
                    <Text className={`text-lg font-bold mb-2 text-gray-800 dark:text-cyber-text ${isRtl ? 'text-right' : 'text-left'}`}>{t('newGame.title', 'Game Title (Optional)')}</Text>
                    <TextInput
                        value={title}
                        onChangeText={setTitle}
                        placeholder={t('newGame.title', 'Game Title')}
                        className={`text-gray-900 dark:text-cyber-text bg-gray-100 dark:bg-cyber-border p-3 rounded-lg ${isRtl ? 'text-right' : 'text-left'}`}
                    />
                </View>

                {/* Location / Field Selection */}
                <View className="bg-white dark:bg-cyber-card p-4 rounded-xl mb-4 shadow-sm">
                    <View className={`flex-row justify-between items-center mb-2 ${isRtl ? 'flex-row-reverse' : ''}`}>
                        <Text className={`text-lg font-bold text-gray-800 dark:text-cyber-text ${isRtl ? 'text-right' : 'text-left'}`}>
                            {t('editGame.location', 'מיקום')}
                        </Text>
                        <TouchableOpacity accessibilityRole="button"
                            onPress={() => {
                                setNewFieldMode((v) => !v);
                                if (!newFieldMode) setSelectedField(null);
                            }}
                            className="bg-brand-mist dark:bg-brand-ink px-3 py-1 rounded-full border border-brand-pale"
                        >
                            <Text className="text-brand-dark dark:text-brand-light font-bold text-xs">
                                {newFieldMode ? t('editGame.chooseFromList', 'בחר מהרשימה') : t('editGame.addNewField', 'הוסף מגרש חדש')}
                            </Text>
                        </TouchableOpacity>
                    </View>

                    {newFieldMode ? (
                        <View className="bg-gray-50 dark:bg-cyber-bg p-3 rounded-lg border border-gray-200 dark:border-cyber-border">
                            <Text className={`text-sm font-bold text-gray-700 dark:text-cyber-text mb-2 ${isRtl ? 'text-right' : 'text-left'}`}>{t('editGame.createNewField', 'צור מגרש חדש')}</Text>
                            <TextInput
                                value={newFieldName}
                                onChangeText={setNewFieldName}
                                placeholder={t('editGame.fieldNamePlaceholder', 'שם המגרש')}
                                className={`text-gray-900 dark:text-cyber-text bg-white dark:bg-cyber-card p-3 rounded-lg mb-2 border border-gray-200 dark:border-cyber-border ${isRtl ? 'text-right' : 'text-left'}`}
                            />
                            <TextInput
                                value={newFieldLocation}
                                onChangeText={setNewFieldLocation}
                                placeholder={t('editGame.fieldLocationPlaceholder', 'מיקום / כתובת')}
                                className={`text-gray-900 dark:text-cyber-text bg-white dark:bg-cyber-card p-3 rounded-lg border border-gray-200 dark:border-cyber-border ${isRtl ? 'text-right' : 'text-left'}`}
                            />
                        </View>
                    ) : (
                        <>
                            {selectedField && (
                                <View className="bg-green-50 dark:bg-brand-ink p-3 rounded-lg mb-3 border border-green-200">
                                    <Text className="text-green-800 font-bold">{selectedField.name}</Text>
                                    {!!selectedField.location && (
                                        <Text className="text-green-700 dark:text-brand-light text-xs mt-1">{selectedField.location}</Text>
                                    )}
                                </View>
                            )}

                            <ScrollView horizontal showsHorizontalScrollIndicator={false} className="mb-3">
                                {cities.map((city) => (
                                    <TouchableOpacity accessibilityRole="button"
                                        key={city}
                                        onPress={() => setSelectedCity(city)}
                                        className={`mr-2 px-4 py-2 rounded-full border ${selectedCity === city ? 'bg-brand border-brand' : 'bg-white dark:bg-cyber-card border-gray-300 dark:border-cyber-border'}`}
                                    >
                                        <Text className={selectedCity === city ? 'text-white' : 'text-gray-700 dark:text-cyber-text'}>{city}</Text>
                                    </TouchableOpacity>
                                ))}
                            </ScrollView>

                            <Text className={`text-sm text-gray-500 dark:text-cyber-muted mb-2 ${isRtl ? 'text-right' : 'text-left'}`}>{t('editGame.chooseField', 'בחר מגרש:')}</Text>
                            <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                                {fields.map((field) => (
                                    <TouchableOpacity accessibilityRole="button"
                                        key={field.id}
                                        onPress={() => {
                                            setSelectedField(field);
                                            setNewFieldMode(false);
                                        }}
                                        className={`mr-3 p-3 rounded-xl border w-40 ${selectedField?.id === field.id ? 'bg-brand-mist dark:bg-brand-ink border-brand' : 'bg-white dark:bg-cyber-card border-gray-200 dark:border-cyber-border'}`}
                                    >
                                        <Text className={`font-bold ${selectedField?.id === field.id ? 'text-brand-dark dark:text-brand-light' : 'text-gray-800 dark:text-cyber-text'}`} numberOfLines={1}>
                                            {field.name}
                                        </Text>
                                        <Text className="text-xs text-gray-500 dark:text-cyber-muted" numberOfLines={1}>{field.location}</Text>
                                    </TouchableOpacity>
                                ))}
                            </ScrollView>
                        </>
                    )}
                </View>

                {/* Date & Time */}
                <View className="bg-white dark:bg-cyber-card p-4 rounded-xl mb-4 shadow-sm">
                    <Text className={`text-lg font-bold mb-4 text-gray-800 dark:text-cyber-text ${isRtl ? 'text-right' : 'text-left'}`}>{t('editGame.when', 'When?')}</Text>
                    <View className={`flex-row justify-between ${isRtl ? 'flex-row-reverse' : ''}`}>
                        <TouchableOpacity accessibilityRole="button"
                            onPress={() => setShowDatePicker(true)}
                            className="flex-1 bg-gray-100 dark:bg-cyber-border p-3 rounded-lg mx-1 items-center"
                        >
                            <Text className="text-gray-500 dark:text-cyber-muted text-xs mb-1">{t('editGame.date', 'Date')}</Text>
                            <Text className="text-gray-800 dark:text-cyber-text font-medium">{formatDate(date, i18n.language)}</Text>
                        </TouchableOpacity>

                        <TouchableOpacity accessibilityRole="button"
                            onPress={() => setShowTimePicker(true)}
                            className="flex-1 bg-gray-100 dark:bg-cyber-border p-3 rounded-lg mx-1 items-center"
                        >
                            <Text className="text-gray-500 dark:text-cyber-muted text-xs mb-1">{t('editGame.time', 'Time')}</Text>
                            <Text className="text-gray-800 dark:text-cyber-text font-medium">{formatTimeOfDay(time, i18n.language)}</Text>
                        </TouchableOpacity>
                    </View>

                    {showDatePicker && (
                        <DateTimePicker value={date} mode="date" display="default" onChange={onDateChange} minimumDate={new Date()} />
                    )}
                    {showTimePicker && (
                        <DateTimePicker value={time} mode="time" display="default" onChange={onTimeChange} />
                    )}
                </View>

                {/* Config */}
                <View className="bg-white dark:bg-cyber-card p-4 rounded-xl mb-4 shadow-sm">
                    <Text className={`text-lg font-bold mb-4 text-gray-800 dark:text-cyber-text ${isRtl ? 'text-right' : 'text-left'}`}>{t('editGame.details', 'Details')}</Text>

                    {/* Max Players Selector */}
                    <View className={`flex-row items-center justify-between mb-4 ${isRtl ? 'flex-row-reverse' : ''}`}>
                        <Text className="text-gray-700 dark:text-cyber-text">{t('newGame.maxPlayers', 'Max Players')}</Text>
                        <TouchableOpacity accessibilityRole="button" onPress={() => setShowMaxPlayersPicker(true)} className="bg-gray-100 dark:bg-cyber-border px-4 py-2 rounded-lg w-28 items-center border border-gray-200 dark:border-cyber-border">
                            <Text className="text-gray-800 dark:text-cyber-text font-bold">{maxPlayers}</Text>
                        </TouchableOpacity>
                    </View>

                    {/* Team Size Selector */}
                    <View className={`flex-row items-center justify-between mb-4 ${isRtl ? 'flex-row-reverse' : ''}`}>
                        <Text className="text-gray-700 dark:text-cyber-text">{t('editGame.teamSize', 'Team Size')}</Text>
                        <TouchableOpacity accessibilityRole="button" onPress={() => setShowTeamSizePicker(true)} className="bg-gray-100 dark:bg-cyber-border px-4 py-2 rounded-lg w-32 items-center border border-gray-200 dark:border-cyber-border">
                            <Text className="text-gray-800 dark:text-cyber-text font-bold text-xs" numberOfLines={1}>
                                {teamSize ? `${teamSize} x ${teamSize}` : t('editGame.none', 'None')}
                            </Text>
                        </TouchableOpacity>
                    </View>

                    {/* Duration Selector */}
                    <View className={`flex-row items-center justify-between mb-4 ${isRtl ? 'flex-row-reverse' : ''}`}>
                        <Text className="text-gray-700 dark:text-cyber-text">{t('newGame.durationLabel', 'משך המשחק')}</Text>
                        <TouchableOpacity
                            testID="edit-game-duration"
                            onPress={() => setShowDurationPicker(true)}
                            accessibilityRole="button"
                            accessibilityLabel={`${t('newGame.durationLabel', 'משך המשחק')}: ${formatDurationHM(parseFloat(duration) || 1)}`}
                            className="bg-gray-100 dark:bg-cyber-border px-4 py-2 min-h-[44px] justify-center rounded-lg w-32 items-center border border-gray-200 dark:border-cyber-border"
                        >
                            <Text className="text-gray-800 dark:text-cyber-text font-bold" numberOfLines={1} style={{ fontVariant: ['tabular-nums'] }}>
                                {formatDurationHM(parseFloat(duration) || 1)}
                            </Text>
                        </TouchableOpacity>
                    </View>

                    {/* Price Selector */}
                    <View className={`flex-row items-center justify-between mb-4 ${isRtl ? 'flex-row-reverse' : ''}`}>
                        <Text className="text-gray-700 dark:text-cyber-text">{t('newGame.price', 'Price')}</Text>
                        <TouchableOpacity accessibilityRole="button" onPress={() => setShowPricePicker(true)} className="bg-gray-100 dark:bg-cyber-border px-4 py-2 rounded-lg w-28 items-center border border-gray-200 dark:border-cyber-border">
                            <Text className="text-gray-800 dark:text-cyber-text font-bold">
                                {price === '0' ? t('game.free', 'Free') : `${price} ₪`}
                            </Text>
                        </TouchableOpacity>
                    </View>

                    <View className={`flex-row items-center justify-between mb-4 ${isRtl ? 'flex-row-reverse' : ''}`}>
                        <Text className="text-gray-700 dark:text-cyber-text font-bold">{t('editGame.privateGame', 'Private Game')}</Text>
                        <Switch value={isPrivate} onValueChange={setIsPrivate} trackColor={{ true: '#059669' }} />
                    </View>

                    {isPrivate && (
                        <View className="mb-4">
                            <FriendsOnlyLinkPolicyPicker value={friendsOnlyLinkPolicy} onChange={setFriendsOnlyLinkPolicy} />
                        </View>
                    )}

                    <View className={`flex-row items-center justify-between ${isRtl ? 'flex-row-reverse' : ''}`}>
                        <Text className="text-gray-700 dark:text-cyber-text font-bold">{t('editGame.requiresApproval', 'Requires Approval to Join')}</Text>
                        <Switch value={requiresApproval} onValueChange={setRequiresApproval} trackColor={{ true: '#059669' }} />
                    </View>
                </View>

                {/* Optional Description */}
                <View className="bg-white dark:bg-cyber-card p-4 rounded-xl mb-4 shadow-sm">
                    <Text className={`text-lg font-bold mb-2 text-gray-800 dark:text-cyber-text ${isRtl ? 'text-right' : 'text-left'}`}>{t('editGame.extraInfo', 'Extra Info')}</Text>
                    <TextInput
                        value={description}
                        onChangeText={setDescription}
                        placeholder={t('editGame.instructionsPlaceholder', 'Any special instructions?')}
                        multiline
                        className={`text-gray-900 dark:text-cyber-text bg-gray-100 dark:bg-cyber-border p-3 rounded-lg h-24 text-top ${isRtl ? 'text-right' : 'text-left'}`}
                    />
                </View>

                {/* Auto Welcome Message */}
                <View className="bg-white dark:bg-cyber-card p-4 rounded-xl mb-4 shadow-sm">
                    <Text className={`text-lg font-bold mb-2 text-gray-800 dark:text-cyber-text ${isRtl ? 'text-right' : 'text-left'}`}>{t('editGame.welcomeAutoTitle', 'הודעת פתיחה אוטומטית (נשלח בפרטי למצטרפים)')}</Text>
                    <TextInput
                        value={welcomeMessage}
                        onChangeText={setWelcomeMessage}
                        placeholder={t('editGame.welcomePlaceholder', 'לדוגמה: אהלן! לשלם בביט למספר 054-1234567')}
                        multiline
                        className={`text-gray-900 dark:text-cyber-text bg-gray-100 dark:bg-cyber-border p-3 rounded-lg h-24 text-top ${isRtl ? 'text-right' : 'text-left'}`}
                    />
                </View>

                {/* Members vs guests (group games only) */}
                {isSeriesGame && (
                    <View className="bg-white dark:bg-cyber-card p-4 rounded-xl mb-4 shadow-sm" testID="guest-settings">
                        <View className={`flex-row justify-between items-center ${isRtl ? 'flex-row-reverse' : ''}`}>
                            <Text className="text-lg font-bold text-gray-800 dark:text-cyber-text">{t('editGame.groupPriority', 'עדיפות לחברי הקבוצה')}</Text>
                            <Switch value={membersOnlyPriority} onValueChange={setMembersOnlyPriority} trackColor={{ true: '#059669' }} />
                        </View>
                        {membersOnlyPriority && (
                            <View className="mt-3">
                                <Text className={`font-bold mb-1 text-gray-700 dark:text-cyber-text ${isRtl ? 'text-right' : 'text-left'}`}>{t('editGame.guestHoursLabel', 'הרשמה לאורחים נפתחת (שעות לפני המשחק)')}</Text>
                                <TextInput value={guestHours} onChangeText={setGuestHours} keyboardType="decimal-pad" className={`text-gray-900 dark:text-cyber-text bg-gray-100 dark:bg-cyber-border p-3 rounded-lg mb-3 ${isRtl ? 'text-right' : 'text-left'}`} />
                                <Text className={`font-bold mb-1 text-gray-700 dark:text-cyber-text ${isRtl ? 'text-right' : 'text-left'}`}>{t('editGame.guestPriceLabel', 'מחיר לאורחים (₪, להצגה בלבד)')}</Text>
                                <TextInput value={guestPrice} onChangeText={setGuestPrice} keyboardType="number-pad" className={`text-gray-900 dark:text-cyber-text bg-gray-100 dark:bg-cyber-border p-3 rounded-lg mb-3 ${isRtl ? 'text-right' : 'text-left'}`} />
                                <Text className={`font-bold mb-1 text-gray-700 dark:text-cyber-text ${isRtl ? 'text-right' : 'text-left'}`}>{t('editGame.guestDescriptionLabel', 'תיאור לאורחים')}</Text>
                                <TextInput value={guestDescription} onChangeText={setGuestDescription} multiline className={`text-gray-900 dark:text-cyber-text bg-gray-100 dark:bg-cyber-border p-3 rounded-lg mb-3 h-20 text-top ${isRtl ? 'text-right' : 'text-left'}`} />
                                <Text className={`font-bold mb-1 text-gray-700 dark:text-cyber-text ${isRtl ? 'text-right' : 'text-left'}`}>{t('editGame.guestWelcomeLabel', 'הודעת פתיחה לאורחים (נשלחת בפרטי)')}</Text>
                                <TextInput value={guestWelcomeMessage} onChangeText={setGuestWelcomeMessage} multiline className={`text-gray-900 dark:text-cyber-text bg-gray-100 dark:bg-cyber-border p-3 rounded-lg h-20 text-top ${isRtl ? 'text-right' : 'text-left'}`} />
                            </View>
                        )}
                    </View>
                )}

                {/* Advanced Options */}
                <View className="bg-white dark:bg-cyber-card p-4 rounded-xl mb-6 shadow-sm">
                    <TouchableOpacity accessibilityRole="button" onPress={() => setShowAdvanced(!showAdvanced)} className={`flex-row justify-between items-center py-2 ${isRtl ? 'flex-row-reverse' : ''}`}>
                        <Text className="text-lg font-bold text-gray-800 dark:text-cyber-text">{t('editGame.advancedOptions', 'Advanced Options')}</Text>
                        <FontAwesome name={showAdvanced ? "chevron-up" : "chevron-down"} size={16} color="#4b5563" />
                    </TouchableOpacity>

                    {showAdvanced && (
                        <View className="mt-4">
                            
                            {/* Future Registration */}
                            <View className="mb-6 p-4 bg-gray-50 dark:bg-cyber-bg rounded-lg border border-gray-100 dark:border-cyber-border">
                                <View className={`flex-row items-center justify-between mb-4 ${isRtl ? 'flex-row-reverse' : ''}`}>
                                    <Text className="text-gray-800 dark:text-cyber-text font-bold text-sm">{t('editGame.futureRegistration', 'Future Registration')}</Text>
                                    <Switch value={futureRegistration} onValueChange={setFutureRegistration} trackColor={{ true: '#059669' }} />
                                </View>
                                {futureRegistration && (
                                    <View className={`flex-row justify-between ${isRtl ? 'flex-row-reverse' : ''}`}>
                                        <TouchableOpacity accessibilityRole="button" onPress={() => setActivePicker('futureRegDate')} className="flex-1 bg-white dark:bg-cyber-card p-2 rounded-lg mx-1 border border-gray-200 dark:border-cyber-border">
                                            <Text className="text-center text-gray-900 dark:text-cyber-text">{formatDate(futureRegDate, i18n.language)}</Text>
                                        </TouchableOpacity>
                                        <TouchableOpacity accessibilityRole="button" onPress={() => setActivePicker('futureRegTime')} className="flex-1 bg-white dark:bg-cyber-card p-2 rounded-lg mx-1 border border-gray-200 dark:border-cyber-border">
                                            <Text className="text-center text-gray-900 dark:text-cyber-text">{formatTimeOfDay(futureRegTime, i18n.language)}</Text>
                                        </TouchableOpacity>
                                    </View>
                                )}
                            </View>

                            {/* Lottery */}
                            <View className="mb-6 p-4 bg-orange-50 rounded-lg border border-orange-100">
                                <View className={`flex-row items-center justify-between mb-4 ${isRtl ? 'flex-row-reverse' : ''}`}>
                                    <Text className="text-orange-900 font-bold text-sm">{t('editGame.lotteryEnabled', 'Lottery')}</Text>
                                    <Switch value={lotteryEnabled} onValueChange={setLotteryEnabled} trackColor={{ true: '#f97316' }} />
                                </View>
                                {lotteryEnabled && (
                                    <>
                                        <View className={`flex-row justify-between mb-4 ${isRtl ? 'flex-row-reverse' : ''}`}>
                                            <TouchableOpacity accessibilityRole="button" onPress={() => setActivePicker('lotteryDate')} className="flex-1 bg-white dark:bg-cyber-card p-2 rounded-lg mx-1 border border-orange-200">
                                                <Text className="text-center text-gray-900 dark:text-cyber-text">{formatDate(lotteryDate, i18n.language)}</Text>
                                            </TouchableOpacity>
                                            <TouchableOpacity accessibilityRole="button" onPress={() => setActivePicker('lotteryTime')} className="flex-1 bg-white dark:bg-cyber-card p-2 rounded-lg mx-1 border border-orange-200">
                                                <Text className="text-center text-gray-900 dark:text-cyber-text">{formatTimeOfDay(lotteryTime, i18n.language)}</Text>
                                            </TouchableOpacity>
                                        </View>
                                        <View className={`flex-row items-center justify-between ${isRtl ? 'flex-row-reverse' : ''}`}>
                                            <Text className="text-orange-900 text-xs">{t('editGame.organizerInLottery', 'Include organizer in lottery')}</Text>
                                            <Switch value={organizerInLottery} onValueChange={setOrganizerInLottery} trackColor={{ true: '#f97316' }} />
                                        </View>
                                    </>
                                )}
                            </View>

                            {/* Public Release Later (Private games only) */}
                            {isPrivate && (
                                <View className="mb-2 p-4 bg-green-50 dark:bg-brand-ink rounded-lg border border-green-100">
                                    <View className={`flex-row items-center justify-between mb-4 ${isRtl ? 'flex-row-reverse' : ''}`}>
                                        <Text className="text-green-900 font-bold text-sm">{t('editGame.makePublicLater', 'Publish to public later')}</Text>
                                        <Switch value={makePublicLater} onValueChange={setMakePublicLater} trackColor={{ true: '#22c55e' }} />
                                    </View>
                                    {makePublicLater && (
                                        <View className={`flex-row justify-between ${isRtl ? 'flex-row-reverse' : ''}`}>
                                            <TouchableOpacity accessibilityRole="button" onPress={() => setActivePicker('publicDate')} className="flex-1 bg-white dark:bg-cyber-card p-2 rounded-lg mx-1 border border-green-200">
                                                <Text className="text-center text-gray-900 dark:text-cyber-text">{formatDate(publicDate, i18n.language)}</Text>
                                            </TouchableOpacity>
                                            <TouchableOpacity accessibilityRole="button" onPress={() => setActivePicker('publicTime')} className="flex-1 bg-white dark:bg-cyber-card p-2 rounded-lg mx-1 border border-green-200">
                                                <Text className="text-center text-gray-900 dark:text-cyber-text">{formatTimeOfDay(publicTime, i18n.language)}</Text>
                                            </TouchableOpacity>
                                        </View>
                                    )}
                                </View>
                            )}

                        </View>
                    )}
                </View>

                {activePicker && (
                    <DateTimePicker
                        value={
                            activePicker.endsWith('Date') ?
                                (activePicker === 'publicDate' ? publicDate : activePicker === 'lotteryDate' ? lotteryDate : futureRegDate) :
                                (activePicker === 'publicTime' ? publicTime : activePicker === 'lotteryTime' ? lotteryTime : futureRegTime)
                        }
                        mode={activePicker.endsWith('Date') ? 'date' : 'time'}
                        display="default"
                        onChange={handleAdvancedDateChange}
                        minimumDate={activePicker.endsWith('Date') ? new Date() : undefined}
                    />
                )}

                {/* ניהול סגל השחקנים */}
                {game && canManage && (
                    <View className="bg-white dark:bg-cyber-card p-4 rounded-xl mb-6 shadow-sm">
                        <Text className={`text-lg font-bold mb-4 text-gray-800 dark:text-cyber-text ${isRtl ? 'text-right' : 'text-left'}`}>
                            {t('editGame.manageRoster', 'ניהול סגל השחקנים')}
                        </Text>

                        {/* צרף חברים */}
                        <View className="mb-4">
                            <Text className={`text-sm font-bold mb-2 text-gray-700 dark:text-cyber-text ${isRtl ? 'text-right' : 'text-left'}`}>
                                {t('editGame.addFriendsTitle', 'צרף חברים למשחק')}
                            </Text>
                            <TextInput
                                value={searchFriendQuery}
                                onChangeText={setSearchFriendQuery}
                                placeholder={t('editGame.searchFriends', 'חפש חברים...')}
                                className="bg-gray-100 dark:bg-cyber-border p-2 rounded-lg text-right mb-3 text-sm text-gray-900 dark:text-cyber-text"
                            />
                            
                            {friends.length === 0 ? (
                                <Text className="text-gray-400 dark:text-cyber-muted text-xs text-center my-2">{t('editGame.noMoreFriends', 'אין חברים נוספים לצירוף')}</Text>
                            ) : (
                                <ScrollView horizontal showsHorizontalScrollIndicator={false} className="flex-row mb-3">
                                    {friends
                                        .filter(f => !searchFriendQuery || f.name?.toLowerCase().includes(searchFriendQuery.toLowerCase()))
                                        .map(friend => {
                                            const isSelected = invitedParticipantIds.includes(friend.id);
                                            return (
                                                <TouchableOpacity accessibilityRole="button"
                                                    key={friend.id}
                                                    onPress={() => {
                                                        if (isSelected) {
                                                            setInvitedParticipantIds(prev => prev.filter(id => id !== friend.id));
                                                        } else {
                                                            setInvitedParticipantIds(prev => [...prev, friend.id]);
                                                        }
                                                    }}
                                                    className={`mr-3 p-2 rounded-xl items-center w-20 border ${isSelected ? 'bg-brand-mist dark:bg-brand-ink border-brand' : 'bg-white dark:bg-cyber-card border-gray-200 dark:border-cyber-border'}`}
                                                >
                                                    <SafeImage
                                                        source={{ uri: friend.imageUrl || "https://ui-avatars.com/api/?name=" + friend.name }}
                                                        className="w-10 h-10 rounded-full bg-gray-200 dark:bg-cyber-border mb-1"
                                                    />
                                                    <Text className="text-[10px] text-center text-gray-600 dark:text-cyber-muted" numberOfLines={1}>
                                                        {friend.name?.split(' ')[0]}
                                                    </Text>
                                                    {isSelected && (
                                                        <View className="absolute top-1 right-1 bg-brand w-4 h-4 rounded-full items-center justify-center">
                                                            <FontAwesome name="check" size={8} color="white" />
                                                        </View>
                                                    )}
                                                </TouchableOpacity>
                                            );
                                        })
                                    }
                                </ScrollView>
                            )}

                            {invitedParticipantIds.length > 0 && (
                                <TouchableOpacity accessibilityRole="button"
                                    onPress={handleAddFriends}
                                    disabled={addingFriends}
                                    className="bg-brand p-2.5 rounded-lg items-center"
                                >
                                    <Text className="text-white font-bold text-sm">
                                        {addingFriends ? t('editGame.addingFriends', 'מצרף...') : t('editGame.addToGame', 'הוסף למשחק ({{count}})', { count: invitedParticipantIds.length })}
                                    </Text>
                                </TouchableOpacity>
                            )}
                        </View>

                        <Text className={`text-sm font-bold mb-2 text-gray-700 dark:text-cyber-text ${isRtl ? 'text-right' : 'text-left'}`}>
                            {t('editGame.registeredPlayers', 'שחקנים רשומים ({{count}})', { count: game.participants?.length || 0 })}
                        </Text>

                        {/* רשימת שחקנים עם שלוש נקודות */}
                        {(game.participants || []).map((p: any) => {
                            const isOrg = p.id === game.organizerId;
                            const isTargetMgr = game.managers?.some((m: any) => m.id === p.id);
                            
                            // A manager can manage any participant except themselves and the organizer
                            // A manager cannot manage other managers. Only the organizer can toggle co-organizer roles.
                            const showOptions = p.id !== user?.id && !isOrg && (isOrganizer || !isTargetMgr);

                            return (
                                <View key={p.id} className={`flex-row justify-between items-center py-2.5 border-b border-gray-100 dark:border-cyber-border ${isRtl ? 'flex-row-reverse' : ''}`}>
                                    <View className={`flex-row items-center ${isRtl ? 'flex-row-reverse' : ''}`}>
                                        <SafeImage
                                            source={{ uri: p.avatar || "https://ui-avatars.com/api/?name=" + p.name }}
                                            className="w-9 h-9 rounded-full bg-gray-200 dark:bg-cyber-border"
                                        />
                                        <View className={`mx-3 ${isRtl ? 'items-end' : 'items-start'}`}>
                                            <Text className="text-sm font-medium text-gray-900 dark:text-cyber-text">{p.name || t('editGame.playerFallback', 'שחקן')}</Text>
                                            <Text className="text-xs text-gray-500 dark:text-cyber-muted">
                                                {isOrg ? t('editGame.roleOrganizer', 'מארגן') : isTargetMgr ? t('editGame.roleManager', 'מנהל') : t('editGame.playerFallback', 'שחקן')}
                                            </Text>
                                        </View>
                                    </View>

                                    {showOptions && (
                                        <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('a11y.playerOptions', 'אפשרויות עבור {{name}}', { name: p.name || t('editGame.playerFallback', 'שחקן') })}
                                            onPress={() => handleRosterOptions(p)}
                                            className="p-2"
                                        >
                                            <FontAwesome name="ellipsis-v" size={16} color="#6b7280" />
                                        </TouchableOpacity>
                                    )}
                                </View>
                            );
                        })}
                    </View>
                )}

                <View style={{ marginBottom: 24 }}>
                    <TouchableOpacity accessibilityRole="button"
                        onPress={handleSubmit}
                        disabled={submitting}
                        className={`p-4 rounded-xl items-center ${submitting ? 'bg-brand-soft' : 'bg-brand'}`}
                    >
                        <Text className="text-white font-bold text-lg">
                            {submitting ? t('editGame.updating', 'Updating...') : t('editGame.saveChanges', 'Save Changes')}
                        </Text>
                    </TouchableOpacity>
                </View>

            </ScrollView>

            {/* Selection Modals */}
            <ScrollSelectionModal
                visible={showMaxPlayersPicker}
                onClose={() => setShowMaxPlayersPicker(false)}
                title={t('newGame.maxPlayers', 'Max Players')}
                options={getMaxPlayersOptions()}
                selectedValue={maxPlayers}
                onSelect={(val) => setMaxPlayers(val)}
            />

            <ScrollSelectionModal
                visible={showTeamSizePicker}
                onClose={() => setShowTeamSizePicker(false)}
                title={t('editGame.teamSize', 'Team Size')}
                options={getTeamSizeOptions(t)}
                selectedValue={teamSize}
                onSelect={(val) => setTeamSize(val)}
            />

            <DurationPickerModal
                visible={showDurationPicker}
                valueHours={parseFloat(duration) || 1}
                onSelect={(hours) => setDuration(String(hours))}
                onClose={() => setShowDurationPicker(false)}
            />

            <ScrollSelectionModal
                visible={showPricePicker}
                onClose={() => setShowPricePicker(false)}
                title={t('newGame.price', 'Price')}
                options={getPriceOptions(t)}
                selectedValue={price}
                onSelect={(val) => setPrice(val)}
            />
        </SafeAreaView>
    );
}
