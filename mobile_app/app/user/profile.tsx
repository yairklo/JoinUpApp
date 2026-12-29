import { View, Text, TouchableOpacity, ScrollView, ActivityIndicator, TextInput, Modal, FlatList, KeyboardAvoidingView, Platform, I18nManager } from 'react-native';
import { gameStartMs } from '@/utils/timezone';
import React, { useEffect, useState } from 'react';
import { useUser, useAuth } from '@clerk/clerk-expo';
import { useRouter, Stack } from 'expo-router';
import { usersApi, UserProfile } from '../../src/services/api/users';
import { gamesApi } from '../../src/services/api/games';
import { fieldsApi } from '../../src/services/api/fields';
import { Game } from '@/types/game';
import { API_BASE } from '../../src/services/api/client';
import LoadingMotif from '@/components/loading/LoadingMotif';
import FontAwesome from '@expo/vector-icons/FontAwesome';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTranslation } from 'react-i18next';
import { SPORT_MAPPING } from '@/utils/sports';
import { useIsAdmin } from '@/hooks/useIsAdmin';
import { useMyAvatar, useMyName, notifyAvatarChanged, notifyNameChanged } from '@/hooks/useMyAvatar';
import { pickOneImage } from '@/utils/pickImage';
import ProfileStats from '@/components/ProfileStats';
import SafeImage from '@/components/SafeImage';
import { useColorMode } from '@/theme/ColorModeContext';
import { appAlert } from '@/i18n/appAlert';

const getPositionOptions = (t: any): Record<string, string[]> => ({
    SOCCER: [
        t('positions.goalkeeper', 'שוער'),
        t('positions.defender', 'בלם'),
        t('positions.fullback', 'מגן'),
        t('positions.midfielder', 'קשר'),
        t('positions.striker', 'חלוץ'),
    ],
    BASKETBALL: [
        t('positions.pointGuard', 'פוינט גארד'),
        t('positions.shootingGuard', 'שוטינג גארד'),
        t('positions.smallForward', 'סמול פורוורד'),
        t('positions.powerForward', 'פאואר פורוורד'),
        t('positions.center', 'סנטר'),
    ],
    TENNIS: [
        t('positions.baseliner', 'שחקן בסיס'),
        t('positions.netPlayer', 'שחקן רשת'),
    ],
});

function calculateAge(birthDate?: string | null) {
    if (!birthDate) return null;
    const diff = Date.now() - new Date(birthDate).getTime();
    return Math.abs(new Date(diff).getUTCFullYear() - 1970);
}

type SportEntry = { sportId: string; position: string };

type GenderValue = 'MALE' | 'FEMALE' | '';

const getGenderLabels = (t: any): Record<'MALE' | 'FEMALE', string> => ({
    MALE: t('profile.male', 'גבר'),
    FEMALE: t('profile.female', 'אישה'),
});

export default function ProfileScreen() {
    const insets = useSafeAreaInsets();
    const { colorMode } = useColorMode();
    // Header and close icons: gray-700 on light, cyber-text on dark.
    const iconColor = colorMode === 'dark' ? '#f1f5f9' : '#374151';
    const closeIconColor = colorMode === 'dark' ? '#94a3b8' : '#6b7280';
    const { t, i18n } = useTranslation();
    const positionOptions = React.useMemo(() => getPositionOptions(t), [t]);
    const genderLabels = React.useMemo(() => getGenderLabels(t), [t]);
    const { user } = useUser();
    const { signOut, getToken } = useAuth();
    const router = useRouter();
    const { isAdmin } = useIsAdmin();

    const [profile, setProfile] = useState<UserProfile | null>(null);
    const [loading, setLoading] = useState(true);
    const [isEditing, setIsEditing] = useState(false);
    const [saving, setSaving] = useState(false);
    const [avatarBusy, setAvatarBusy] = useState(false);
    const [avatarError, setAvatarError] = useState<string | null>(null);
    const myName = useMyName();
    const { imageUrl: displayAvatar, hasImage: hasAvatar } = useMyAvatar();

    // Form state
    const [form, setForm] = useState({ name: '', city: '', phone: '', gender: '' as GenderValue, sportsData: [] as SportEntry[] });
    // Per-sport free-text input state (keyed by sportId)
    const [customTexts, setCustomTexts] = useState<Record<string, string>>({});

    // Sport picker modal
    const [sportModalVisible, setSportModalVisible] = useState(false);
    // City picker modal
    const [cityModalVisible, setCityModalVisible] = useState(false);
    const [cities, setCities] = useState<string[]>([]);

    useEffect(() => {
        fieldsApi.getCities().then(setCities).catch(() => {});
    }, []);
    const [availableSports, setAvailableSports] = useState<{ id: string; name: string }[]>([]);

    const [myGames, setMyGames] = useState<Game[]>([]);
    const [gamesTab, setGamesTab] = useState(0); // 0 = Upcoming, 1 = Past

    useEffect(() => {
        if (!user?.id) return;
        loadProfile();
        loadSports();
    }, [user?.id]);

    const loadProfile = async () => {
        try {
            const token = await getToken();
            if (token && user) {
                const data = await usersApi.getProfile(user.id, token);
                setProfile(data);

                setForm({
                    name: data?.name || '',
                    city: data?.city || '',
                    phone: data?.phone || '',
                    gender: data?.gender === 'MALE' || data?.gender === 'FEMALE' ? data.gender : '',
                    sportsData: (data?.sports || []).map(s => ({ sportId: s.id, position: s.position || '' })),
                });
                
                const games = await gamesApi.getMyGames(token);
                setMyGames(games);
            }
        } catch (err) {
            console.error("Failed to load profile", err);
        } finally {
            setLoading(false);
        }
    };

    const loadSports = async () => {
        try {
            const res = await fetch(`${API_BASE}/api/users/sports`);
            if (res.ok) setAvailableSports(await res.json());
        } catch (err) {
            console.error("Failed to load sports", err);
        }
    };

    const handleSignOut = async () => {
        try {
            await signOut();
            router.replace('/sign-in');
        } catch (err) {
            console.error("Sign out failed", err);
        }
    };

    const handleSave = async () => {
        if (!user?.id) return;
        setSaving(true);
        try {
            const token = await getToken();
            if (token) {
                const updated = await usersApi.updateProfile(user.id, {
                    ...form,
                    name: form.name.trim() || undefined,
                    gender: form.gender || null,
                }, token);
                setProfile(prev => ({ ...updated, groups: prev?.groups }));
                if (typeof updated?.name === 'string') notifyNameChanged(updated.name);
                setIsEditing(false);
            }
        } catch (err) {
            appAlert(t("profile.error", "שגיאה"), t("profile.updateFailed", "עדכון הפרופיל נכשל"));
        } finally {
            setSaving(false);
        }
    };

    const handlePickAvatar = async () => {
        if (!user?.id || avatarBusy) return;
        setAvatarError(null);
        const picked = await pickOneImage();
        if (!picked) return;
        setAvatarBusy(true);
        try {
            const token = await getToken();
            if (!token) throw new Error(t('upload.reauth', 'נדרש להתחבר מחדש'));
            const result = await usersApi.uploadImage(user.id, picked, token);
            notifyAvatarChanged(result.imageUrl);
            setProfile(prev => (prev ? { ...prev, imageUrl: result.imageUrl } : prev));
        } catch (err) {
            setAvatarError(err instanceof Error ? err.message : t('upload.avatarUploadFailed', 'העלאת התמונה נכשלה'));
        } finally {
            setAvatarBusy(false);
        }
    };

    const handleRemoveAvatar = async () => {
        if (!user?.id || avatarBusy) return;
        setAvatarError(null);
        setAvatarBusy(true);
        try {
            const token = await getToken();
            if (!token) throw new Error(t('upload.reauth', 'נדרש להתחבר מחדש'));
            await usersApi.removeImage(user.id, token);
            notifyAvatarChanged(null);
            setProfile(prev => (prev ? { ...prev, imageUrl: undefined } : prev));
        } catch (err) {
            setAvatarError(err instanceof Error ? err.message : t('upload.avatarRemoveFailed', 'הסרת התמונה נכשלה'));
        } finally {
            setAvatarBusy(false);
        }
    };

    const handleCancelEdit = () => {
        if (avatarBusy) return;
        setIsEditing(false);
        setForm({
            name: profile?.name || '',
            city: profile?.city || '',
            phone: profile?.phone || '',
            gender: profile?.gender === 'MALE' || profile?.gender === 'FEMALE' ? profile.gender : '',
            sportsData: (profile?.sports || []).map(s => ({ sportId: s.id, position: s.position || '' })),
        });
    };

    const addSport = (sportId: string) => {
        if (form.sportsData.some(s => s.sportId === sportId)) return;
        setForm(prev => ({ ...prev, sportsData: [...prev.sportsData, { sportId, position: '' }] }));
        setSportModalVisible(false);
    };

    const removeSport = (sportId: string) => {
        setForm(prev => ({ ...prev, sportsData: prev.sportsData.filter(s => s.sportId !== sportId) }));
    };

    // Toggle a preset position on/off in the comma-separated positions string
    const togglePosition = (sportId: string, pos: string) => {
        setForm(prev => ({
            ...prev,
            sportsData: prev.sportsData.map(s => {
                if (s.sportId !== sportId) return s;
                const current = s.position ? s.position.split(',').map(p => p.trim()).filter(Boolean) : [];
                const exists = current.includes(pos);
                const updated = exists ? current.filter(p => p !== pos) : [...current, pos];
                return { ...s, position: updated.join(', ') };
            })
        }));
    };

    const addCustomPosition = (sportId: string, customPos: string) => {
        if (!customPos.trim()) return;
        setForm(prev => ({
            ...prev,
            sportsData: prev.sportsData.map(s => {
                if (s.sportId !== sportId) return s;
                const current = s.position ? s.position.split(',').map(p => p.trim()).filter(Boolean) : [];
                if (current.includes(customPos.trim())) return s;
                return { ...s, position: [...current, customPos.trim()].join(', ') };
            })
        }));
    };

    const removePositionTag = (sportId: string, pos: string) => {
        setForm(prev => ({
            ...prev,
            sportsData: prev.sportsData.map(s => {
                if (s.sportId !== sportId) return s;
                const current = s.position ? s.position.split(',').map(p => p.trim()).filter(Boolean) : [];
                const updated = current.filter(p => p !== pos);
                return { ...s, position: updated.join(', ') };
            })
        }));
    };

    const unaddedSports = availableSports.filter(
        sport => !form.sportsData.some(s => s.sportId === sport.id)
    );

    if (loading) {
        return (
            <SafeAreaView className="flex-1 bg-gray-50 dark:bg-cyber-bg items-center justify-center">
                <LoadingMotif id="brand-pulse" label={t('profile.loadingProfile', 'טוען פרופיל…')} />
            </SafeAreaView>
        );
    }

    const profileRtl = I18nManager.isRTL || i18n.language?.startsWith('he');
    const fieldAlign = {
        textAlign: (profileRtl ? 'right' : 'left') as 'right' | 'left',
        writingDirection: (profileRtl ? 'rtl' : 'ltr') as 'rtl' | 'ltr',
    };
    const fieldText = { ...fieldAlign, width: '100%' as const };

    return (
        <SafeAreaView className="flex-1 bg-gray-50 dark:bg-cyber-bg" edges={['top', 'bottom']}>
            <Stack.Screen options={{ 
                headerShown: false
            }} />
            
            {/* Custom Header Bar */}
            <View className="flex-row items-center px-4 py-3 bg-white dark:bg-cyber-card border-b border-gray-150 dark:border-cyber-border shadow-sm">
                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('a11y.back', 'חזרה')} onPress={() => router.back()} className="w-10 h-10 items-center justify-center">
                    <FontAwesome name="chevron-right" size={18} color={iconColor} />
                </TouchableOpacity>
                <Text className="flex-1 text-center font-extrabold text-lg text-gray-900 dark:text-cyber-text">
                    {t('profile.personalDetails', 'הפרופיל שלי')}
                </Text>
                {isAdmin && (
                    <TouchableOpacity accessibilityRole="button"
                        onPress={() => router.push('/admin')}
                        className="w-10 h-10 items-center justify-center"
                        accessibilityLabel={t('profile.admin', 'ניהול')}
                    >
                        <FontAwesome name="shield" size={19} color={iconColor} />
                    </TouchableOpacity>
                )}
                {/* Main settings hub: notifications, privacy, blocked users, sign out, account deletion. */}
                <TouchableOpacity accessibilityRole="button"
                    onPress={() => router.push('/settings' as any)}
                    className="w-10 h-10 items-center justify-center"
                    accessibilityLabel={t('settings.title', 'הגדרות')}
                >
                    <FontAwesome name="cog" size={20} color={iconColor} />
                </TouchableOpacity>
            </View>

            {/* Edge-to-edge Android does not resize for the keyboard, so pad explicitly there; iOS is
                handled by the ScrollView's automaticallyAdjustKeyboardInsets (avoid double adjusting). */}
            <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'android' ? 'padding' : undefined}>
            <ScrollView className="flex-1" contentContainerStyle={{ paddingBottom: 40, paddingTop: 10 }} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
                {/* Header details */}
                <View className="items-center py-6 bg-white dark:bg-cyber-card rounded-2xl mx-4 shadow-sm mb-4 border border-gray-100 dark:border-cyber-border">
                    <TouchableOpacity accessibilityRole="button"
                        onPress={handlePickAvatar}
                        disabled={!isEditing || avatarBusy}
                        accessibilityLabel={t('upload.avatarChange', 'החלפת תמונה')}
                        className="mb-3"
                    >
                        <SafeImage
                            source={{ uri: displayAvatar }}
                            className="w-24 h-24 rounded-full bg-gray-200 dark:bg-cyber-border border-2 border-brand-mist"
                        />
                        {avatarBusy && (
                            <View className="absolute inset-0 rounded-full bg-black/40 items-center justify-center">
                                <ActivityIndicator color="#fff" />
                            </View>
                        )}
                        {isEditing && !avatarBusy && (
                            <View className="absolute bottom-0 right-0 w-8 h-8 rounded-full bg-brand items-center justify-center border-2 border-white">
                                <FontAwesome name="camera" size={13} color="#fff" />
                            </View>
                        )}
                    </TouchableOpacity>
                    {isEditing && (
                        <View className="items-center mb-3">
                            {avatarBusy ? (
                                <Text className="text-gray-500 dark:text-cyber-muted text-xs">{t('upload.avatarUploading', 'מעלה תמונה…')}</Text>
                            ) : (
                                hasAvatar && (
                                    <TouchableOpacity accessibilityRole="button" onPress={handleRemoveAvatar}>
                                        <Text className="text-red-600 text-xs font-bold">{t('upload.avatarRemove', 'הסרת תמונה')}</Text>
                                    </TouchableOpacity>
                                )
                            )}
                            {avatarError && <Text className="text-red-600 text-xs mt-1 text-center">{avatarError}</Text>}
                        </View>
                    )}
                    <Text className="text-xl font-black text-gray-900 dark:text-cyber-text">{myName || 'User'}</Text>
                    <Text className="text-gray-400 dark:text-cyber-muted text-sm mt-1">{user?.primaryEmailAddress?.emailAddress}</Text>
                </View>

                {/* Personal Details Form */}
                <View className="bg-white dark:bg-cyber-card p-6 rounded-2xl mx-4 shadow-sm mb-4 border border-gray-100 dark:border-cyber-border">
                    <View className="flex-row justify-between items-center mb-4 border-b border-gray-100 dark:border-cyber-border pb-2">
                        <Text className="flex-1 text-lg font-black text-gray-900 dark:text-cyber-text" style={fieldAlign}>{t('profile.personalDetails', 'פרטים אישיים')}</Text>
                        {!isEditing && (
                            <TouchableOpacity accessibilityRole="button"
                                onPress={() => setIsEditing(true)}
                                className="flex-row items-center bg-brand-mist px-3 py-1.5 rounded-lg border border-brand-pale"
                            >
                                <FontAwesome name="edit" size={14} color="#059669" style={{ marginRight: 5 }} />
                                <Text className="text-brand font-bold text-sm">{t('profile.editProfile', 'ערוך')}</Text>
                            </TouchableOpacity>
                        )}
                    </View>

                    {/* Name */}
                    {isEditing && (
                        <View className="mb-4">
                            <Text className="text-gray-400 dark:text-cyber-muted text-xs mb-1" style={fieldText}>{t('profile.name', 'שם')}</Text>
                            <TextInput
                                value={form.name}
                                onChangeText={(val) => setForm(prev => ({ ...prev, name: val }))}
                                className="bg-gray-50 dark:bg-cyber-bg border border-gray-200 dark:border-cyber-border rounded-xl px-4 py-3 text-gray-800 dark:text-cyber-text text-sm"
                                style={fieldText}
                                maxLength={60}
                                placeholderTextColor="#9ca3af"
                            />
                        </View>
                    )}

                    {/* City */}
                    <View className="mb-4">
                        <Text className="text-gray-400 dark:text-cyber-muted text-xs mb-1" style={fieldText}>{t('profile.city', 'עיר')}</Text>
                        {isEditing ? (
                            <TouchableOpacity accessibilityRole="button"
                                onPress={() => setCityModalVisible(true)}
                                className="bg-gray-50 dark:bg-cyber-bg border border-gray-200 dark:border-cyber-border rounded-xl px-4 py-3 flex-row items-center"
                            >
                                <FontAwesome name="chevron-left" size={12} color="#9ca3af" style={{ marginLeft: 8 }} />
                                <Text className={form.city ? "text-gray-800 text-sm flex-1" : "text-gray-400 text-sm flex-1"} style={fieldAlign}>
                                    {form.city || t('profile.selectCityFromList', 'בחרו עיר מהרשימה')}
                                </Text>
                            </TouchableOpacity>
                        ) : (
                            <Text className="text-gray-800 dark:text-cyber-text font-bold text-base" style={fieldText}>{profile?.city || t('profile.unknownCity', 'לא צוין')}</Text>
                        )}
                    </View>

                    {/* Phone */}
                    <View className="mb-4">
                        <Text className="text-gray-400 dark:text-cyber-muted text-xs mb-1" style={fieldText}>{t('profile.phone', 'טלפון')}</Text>
                        {isEditing ? (
                            <TextInput
                                value={form.phone}
                                onChangeText={(val) => setForm(prev => ({ ...prev, phone: val }))}
                                className="bg-gray-50 dark:bg-cyber-bg border border-gray-200 dark:border-cyber-border rounded-xl px-4 py-3 text-gray-800 dark:text-cyber-text text-sm"
                                style={fieldText}
                                placeholder={t('profile.phonePlaceholder', 'למשל: 0501234567')}
                                keyboardType="phone-pad"
                                placeholderTextColor="#9ca3af"
                            />
                        ) : (
                            <Text className="text-gray-800 dark:text-cyber-text font-bold text-base" style={fieldText}>{profile?.phone || t('profile.unknownPhone', 'לא צוין')}</Text>
                        )}
                    </View>

                    {/* Gender */}
                    <View className="mb-4">
                        <Text className="text-gray-400 dark:text-cyber-muted text-xs mb-1" style={fieldText}>{t('profile.gender', 'מין')}</Text>
                        {isEditing ? (
                            <View className="flex-row justify-start gap-2">
                                {([
                                    { value: 'MALE' as const, label: genderLabels.MALE },
                                    { value: 'FEMALE' as const, label: genderLabels.FEMALE },
                                ]).map((opt) => {
                                    const selected = form.gender === opt.value;
                                    return (
                                        <TouchableOpacity accessibilityRole="button"
                                            key={opt.value}
                                            onPress={() => setForm(prev => ({
                                                ...prev,
                                                gender: prev.gender === opt.value ? '' : opt.value,
                                            }))}
                                            className={`px-4 py-2 rounded-xl border ${selected ? 'bg-brand border-brand' : 'bg-gray-50 dark:bg-cyber-bg border-gray-200 dark:border-cyber-border'}`}
                                        >
                                            <Text className={`font-bold text-sm ${selected ? 'text-white' : 'text-gray-700 dark:text-cyber-text'}`}>
                                                {opt.label}
                                            </Text>
                                        </TouchableOpacity>
                                    );
                                })}
                            </View>
                        ) : (
                            <Text className="text-gray-800 dark:text-cyber-text font-bold text-base" style={fieldText}>
                                {profile?.gender && (profile.gender === 'MALE' || profile.gender === 'FEMALE') ? genderLabels[profile.gender] : t('profile.unknownGender', 'לא צוין')}
                            </Text>
                        )}
                    </View>

                    {/* Email */}
                    <View className="mb-4">
                        <Text className="text-gray-400 dark:text-cyber-muted text-xs mb-1" style={fieldText}>{t('profile.email', 'אימייל')}</Text>
                        <Text className="text-gray-800 dark:text-cyber-text font-bold text-base" style={fieldText}>
                            {profile?.email || user?.primaryEmailAddress?.emailAddress || t('profile.unknownEmail', 'לא צוין')}
                        </Text>
                    </View>

                    {/* Age */}
                    <View className="mb-2">
                        <Text className="text-gray-400 dark:text-cyber-muted text-xs mb-1" style={fieldText}>{t('profile.age', 'גיל')}</Text>
                        <Text className="text-gray-800 dark:text-cyber-text font-bold text-base" style={fieldText}>
                            {calculateAge(profile?.birthDate) || t('profile.unknownAge', 'לא ידוע')}
                        </Text>
                    </View>

                    {isEditing && avatarError && (
                        <Text className="text-red-600 text-xs mt-4" style={fieldText}>{avatarError}</Text>
                    )}
                    {isEditing && (
                        <View className="flex-row gap-3 mt-4">
                            <TouchableOpacity accessibilityRole="button"
                                onPress={handleCancelEdit}
                                className="flex-1 py-3 rounded-xl border border-gray-200 dark:border-cyber-border items-center bg-gray-50 dark:bg-cyber-bg"
                            >
                                <Text className="text-red-600 font-bold">{t('profile.cancel', 'ביטול')}</Text>
                            </TouchableOpacity>
                            <TouchableOpacity accessibilityRole="button"
                                onPress={handleSave}
                                disabled={saving || avatarBusy}
                                className={`flex-1 py-3 rounded-xl items-center ${saving || avatarBusy ? 'bg-brand-soft' : 'bg-brand'}`}
                            >
                                {saving ? <ActivityIndicator color="white" /> : <Text className="text-white font-bold">{t('profile.save', 'שמור')}</Text>}
                            </TouchableOpacity>
                        </View>
                    )}
                </View>

                {/* My groups (recurring series) */}
                {!isEditing && profile?.groups && profile.groups.length > 0 && (
                    <View className="bg-white dark:bg-cyber-card p-6 rounded-2xl mx-4 shadow-sm mb-4 border border-gray-100 dark:border-cyber-border">
                        <Text className="text-lg font-black text-gray-900 dark:text-cyber-text mb-3 text-right">{t('profile.myGroups', 'הקבוצות שלי')}</Text>
                        <View className="flex-row flex-wrap gap-2">
                            {profile.groups.map((g) => (
                                <TouchableOpacity accessibilityRole="button"
                                    key={g.id}
                                    onPress={() => router.push(`/series/${g.id}`)}
                                    className="bg-brand-mist border border-brand-pale rounded-full px-3 py-1.5"
                                >
                                    <Text className="text-brand font-bold text-sm">{g.title || g.fieldName}</Text>
                                </TouchableOpacity>
                            ))}
                        </View>
                    </View>
                )}

                {/* Sports & Positions */}
                <View className="bg-white dark:bg-cyber-card p-6 rounded-2xl mx-4 shadow-sm mb-4 border border-gray-100 dark:border-cyber-border">
                    <View className="flex-row justify-between items-center mb-4 border-b border-gray-100 dark:border-cyber-border pb-2">
                        <Text className="text-lg font-black text-gray-900 dark:text-cyber-text">{t('profile.sportsAndPositions', 'ספורט ועמדות')}</Text>
                        {isEditing && (
                            <TouchableOpacity accessibilityRole="button"
                                onPress={() => setSportModalVisible(true)}
                                className="flex-row items-center bg-brand px-3 py-1.5 rounded-lg"
                                disabled={unaddedSports.length === 0}
                            >
                                <FontAwesome name="plus" size={12} color="white" style={{ marginRight: 5 }} />
                                <Text className="text-white font-bold text-sm">{t('profile.add', 'הוסף')}</Text>
                            </TouchableOpacity>
                        )}
                    </View>

                    {(isEditing ? form.sportsData : profile?.sports?.map(s => ({ sportId: s.id, position: s.position || '' })) || []).length === 0 ? (
                        <View className="items-center py-4">
                            <FontAwesome name="futbol-o" size={32} color="#d1d5db" />
                            <Text className="text-gray-400 dark:text-cyber-muted mt-2 text-center text-sm">
                                {isEditing ? t('profile.pressAddSport', 'לחץ "הוסף" כדי להוסיף ענף ספורט') : t('profile.noSportsDefined', 'לא הוגדרו ענפי ספורט')}
                            </Text>
                        </View>
                    ) : isEditing ? (
                        <View>
                            {form.sportsData.map((s) => {
                                const sportName = t(`sports.${s.sportId.toLowerCase()}`, SPORT_MAPPING[s.sportId] || s.sportId);
                                const positions = positionOptions[s.sportId] || [];
                                return (
                                    <View key={s.sportId} className="mb-4 bg-gray-50 dark:bg-cyber-bg rounded-xl p-3 border border-gray-100 dark:border-cyber-border">
                                        <View className="flex-row justify-between items-center mb-2">
                                            <View className="flex-row items-center">
                                                <View className="w-8 h-8 bg-brand-pale rounded-full items-center justify-center mr-2">
                                                    <FontAwesome name="futbol-o" size={14} color="#059669" />
                                                </View>
                                                <Text className="font-bold text-gray-800 dark:text-cyber-text">{sportName}</Text>
                                            </View>
                                            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('a11y.removeItem', 'הסרת {{name}}', { name: sportName })} onPress={() => removeSport(s.sportId)} className="p-1">
                                                <FontAwesome name="times-circle" size={20} color="#ef4444" />
                                            </TouchableOpacity>
                                        </View>
                                        
                                        {/* Selected positions */}
                                        {(() => {
                                            const selectedPositions = s.position ? s.position.split(',').map(p => p.trim()).filter(Boolean) : [];
                                            if (selectedPositions.length === 0) return null;
                                            return (
                                                <View className="flex-row flex-wrap mb-2">
                                                    {selectedPositions.map(pos => (
                                                        <View key={pos} className="flex-row items-center bg-brand px-2.5 py-1 rounded-full mr-1.5 mb-1.5">
                                                            <Text className="text-white text-xs font-medium mr-1">{pos}</Text>
                                                            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('a11y.removeItem', 'הסרת {{name}}', { name: pos })} onPress={() => removePositionTag(s.sportId, pos)} hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}>
                                                                <FontAwesome name="times" size={10} color="rgba(255,255,255,0.8)" />
                                                            </TouchableOpacity>
                                                        </View>
                                                    ))}
                                                </View>
                                            );
                                        })()}

                                        {/* Preset positions */}
                                        {positions.length > 0 && (
                                            <View className="mb-2">
                                                <Text className="text-xs text-gray-500 dark:text-cyber-muted mb-2">{t('profile.selectPositionsHint', 'בחר עמדות (ניתן לבחור מספר):')}</Text>
                                                <ScrollView horizontal showsHorizontalScrollIndicator={false}>
                                                    <View className="flex-row">
                                                        {positions.map(pos => {
                                                            const selected = s.position.split(',').map(p => p.trim()).includes(pos);
                                                            return (
                                                                <TouchableOpacity accessibilityRole="button"
                                                                    key={pos}
                                                                    onPress={() => togglePosition(s.sportId, pos)}
                                                                    className={`px-3 py-1.5 rounded-full mr-2 border ${selected ? 'bg-brand-pale border-brand-light' : 'bg-white dark:bg-cyber-card border-gray-200 dark:border-cyber-border'}`}
                                                                >
                                                                    <Text className={`text-xs font-medium ${selected ? 'text-brand-dark' : 'text-gray-600 dark:text-cyber-muted'}`}>{pos}</Text>
                                                                </TouchableOpacity>
                                                            );
                                                        })}
                                                    </View>
                                                </ScrollView>
                                            </View>
                                        )}

                                        {/* Free text custom position */}
                                        <View className="mt-1">
                                            <Text className="text-xs text-gray-500 dark:text-cyber-muted mb-1">{t('profile.addCustomPosition', 'הוסף עמדה חופשית:')}</Text>
                                            <View className="flex-row">
                                                <TextInput
                                                    value={customTexts[s.sportId] || ''}
                                                    onChangeText={(v) => setCustomTexts(prev => ({ ...prev, [s.sportId]: v }))}
                                                    placeholder={t('profile.customPositionPlaceholder', 'למשל: קשר פוגעני, חלוץ שני...')}
                                                    className="bg-white dark:bg-cyber-card border border-gray-200 dark:border-cyber-border rounded-lg px-3 py-2 text-sm flex-1 mr-2 text-right"
                                                    placeholderTextColor="#9ca3af"
                                                    onSubmitEditing={() => {
                                                        addCustomPosition(s.sportId, customTexts[s.sportId] || '');
                                                        setCustomTexts(prev => ({ ...prev, [s.sportId]: '' }));
                                                    }}
                                                    returnKeyType="done"
                                                />
                                                <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('a11y.addPosition', 'הוספת עמדה')}
                                                    onPress={() => {
                                                        addCustomPosition(s.sportId, customTexts[s.sportId] || '');
                                                        setCustomTexts(prev => ({ ...prev, [s.sportId]: '' }));
                                                    }}
                                                    disabled={!(customTexts[s.sportId] || '').trim()}
                                                    className={`px-3 rounded-lg items-center justify-center ${(customTexts[s.sportId] || '').trim() ? 'bg-brand' : 'bg-gray-200 dark:bg-cyber-border'}`}
                                                >
                                                    <FontAwesome name="plus" size={14} color={(customTexts[s.sportId] || '').trim() ? 'white' : '#9ca3af'} />
                                                </TouchableOpacity>
                                            </View>
                                        </View>
                                    </View>
                                );
                            })}
                        </View>
                    ) : (
                        <View>
                            {profile?.sports?.map(s => {
                                const sportKey = (s.name || s.id || '').toLowerCase();
                                const sportDisplayName = t(`sports.${sportKey}`, SPORT_MAPPING[s.name] || SPORT_MAPPING[s.id] || s.name);
                                const positions = s.position ? s.position.split(',').map(p => p.trim()).filter(Boolean) : [];
                                return (
                                    <View key={s.id} className="mb-3 last:mb-0">
                                        <View className="flex-row items-center mb-1.5">
                                            <View className="w-7 h-7 bg-brand-pale rounded-full items-center justify-center mr-2">
                                                <FontAwesome name="futbol-o" size={12} color="#059669" />
                                            </View>
                                            <Text className="font-bold text-gray-800 dark:text-cyber-text">{sportDisplayName}</Text>
                                        </View>
                                        {positions.length > 0 ? (
                                            <View className="flex-row flex-wrap mr-9">
                                                {positions.map(pos => (
                                                    <View key={pos} className="bg-brand-mist px-2.5 py-1 rounded-full border border-brand-pale mr-1.5 mb-1">
                                                        <Text className="text-brand-dark text-xs font-medium">{pos}</Text>
                                                    </View>
                                                ))}
                                            </View>
                                        ) : (
                                            <Text className="text-gray-400 dark:text-cyber-muted text-xs mr-9">{t('profile.general', 'כללי')}</Text>
                                        )}
                                    </View>
                                );
                            })}
                        </View>
                    )}
                </View>

                {/* Games Tabs */}
                <View className="bg-white dark:bg-cyber-card p-6 rounded-2xl mx-4 shadow-sm mb-4 border border-gray-100 dark:border-cyber-border">
                    <View className="flex-row border-b border-gray-100 dark:border-cyber-border mb-4">
                        <TouchableOpacity accessibilityRole="button" 
                            onPress={() => setGamesTab(0)}
                            className={`flex-1 pb-3 items-center border-b-2 ${gamesTab === 0 ? 'border-brand' : 'border-transparent'}`}
                        >
                            <Text className={`font-bold ${gamesTab === 0 ? 'text-brand' : 'text-gray-400 dark:text-cyber-muted'}`}>{t('profile.upcomingGames', 'משחקים קרובים')}</Text>
                        </TouchableOpacity>
                        <TouchableOpacity accessibilityRole="button" 
                            onPress={() => setGamesTab(1)}
                            className={`flex-1 pb-3 items-center border-b-2 ${gamesTab === 1 ? 'border-brand' : 'border-transparent'}`}
                        >
                            <Text className={`font-bold ${gamesTab === 1 ? 'text-brand' : 'text-gray-400 dark:text-cyber-muted'}`}>{t('profile.pastGames', 'היסטוריית משחקים')}</Text>
                        </TouchableOpacity>
                    </View>

                    <View>
                        {(() => {
                            const now = new Date();
                            const upcomingGames = myGames.filter(g => gameStartMs(g) >= now.getTime());
                            const pastGames = myGames.filter(g => gameStartMs(g) < now.getTime());

                            if (gamesTab === 0) {
                                return upcomingGames.length > 0 ? (
                                    upcomingGames.map(g => (
                                        <TouchableOpacity accessibilityRole="button" 
                                            key={g.id} 
                                            onPress={() => router.push(`/game/${g.id}`)}
                                            className="mb-3 p-3 border border-gray-100 dark:border-cyber-border rounded-xl bg-gray-50 dark:bg-cyber-bg"
                                        >
                                            <Text className="font-bold text-gray-800 dark:text-cyber-text">{g.title || g.fieldName}</Text>
                                            <Text className="text-gray-500 dark:text-cyber-muted text-sm mt-1">{new Date(g.date).toLocaleDateString(i18n.language === 'en' ? 'en-US' : 'he-IL')} • {g.time}</Text>
                                            {g.fieldLocation && <Text className="text-gray-400 dark:text-cyber-muted text-xs mt-1">{g.fieldLocation}</Text>}
                                        </TouchableOpacity>
                                    ))
                                ) : (
                                    <Text className="text-gray-400 dark:text-cyber-muted text-center py-2">{t('profile.noUpcomingGames', 'אין משחקים קרובים.')}</Text>
                                );
                            } else {
                                return pastGames.length > 0 ? (
                                    pastGames.map(g => (
                                        <TouchableOpacity accessibilityRole="button" 
                                            key={g.id} 
                                            onPress={() => router.push(`/game/${g.id}`)}
                                            className="mb-3 p-3 border border-gray-100 dark:border-cyber-border rounded-xl bg-gray-50 dark:bg-cyber-bg"
                                        >
                                            <Text className="font-bold text-gray-800 dark:text-cyber-text">{g.title || g.fieldName}</Text>
                                            <Text className="text-gray-500 dark:text-cyber-muted text-sm mt-1">{new Date(g.date).toLocaleDateString(i18n.language === 'en' ? 'en-US' : 'he-IL')} • {g.time}</Text>
                                            {g.fieldLocation && <Text className="text-gray-400 dark:text-cyber-muted text-xs mt-1">{g.fieldLocation}</Text>}
                                        </TouchableOpacity>
                                    ))
                                ) : (
                                    <Text className="text-gray-400 dark:text-cyber-muted text-center py-2">{t('profile.noPastGames', 'אין היסטוריית משחקים.')}</Text>
                                );
                            }
                        })()}
                    </View>
                </View>

                {/* Own match stats; banner shows when hidden from others */}
                {user?.id ? (
                    <View className="mx-4 mb-4">
                        <ProfileStats userId={user.id} isOwner />
                    </View>
                ) : null}

                {/* Bug Report / Feedback */}
                <TouchableOpacity accessibilityRole="button"
                    onPress={() => router.push('/settings/feedback' as any)}
                    className="bg-white dark:bg-cyber-card p-4 rounded-2xl mx-4 shadow-sm mb-4 border border-gray-100 dark:border-cyber-border flex-row items-center justify-between"
                >
                    <View className="flex-row items-center">
                        <View className="w-9 h-9 rounded-full bg-brand-pale items-center justify-center mr-3">
                            <FontAwesome name="commenting-o" size={16} color="#059669" />
                        </View>
                        <Text className="text-base font-bold text-gray-800 dark:text-cyber-text">
                            {t('settings.feedback', 'דיווח על באג / יצירת קשר')}
                        </Text>
                    </View>
                    <FontAwesome name="chevron-left" size={14} color="#9ca3af" />
                </TouchableOpacity>

                {/* Sign Out */}
                <TouchableOpacity accessibilityRole="button"
                    testID="profile-sign-out"
                    onPress={handleSignOut}
                    className="bg-red-50 p-4 rounded-xl items-center border border-red-100 mx-4 mb-8 shadow-sm"
                >
                    <Text className="text-red-600 font-bold text-lg">{t("profile.signOut", "התנתק")}</Text>
                </TouchableOpacity>
            </ScrollView>
            </KeyboardAvoidingView>

            {/* Sport Picker Modal */}
            <Modal
                animationType="slide"
                transparent
                visible={sportModalVisible}
                onRequestClose={() => setSportModalVisible(false)}
            >
                <View className="flex-1 justify-end bg-black/50">
                    <View className="bg-white dark:bg-cyber-card rounded-t-3xl p-6" style={{ maxHeight: '60%', paddingBottom: insets.bottom + 24 }}>
                        <View className="flex-row justify-between items-center mb-4">
                            <Text className="text-xl font-bold text-gray-800 dark:text-cyber-text">{t('profile.selectSportModalTitle', 'בחר ענף ספורט')}</Text>
                            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('a11y.close', 'סגירה')} onPress={() => setSportModalVisible(false)}>
                                <FontAwesome name="times" size={22} color={closeIconColor} />
                            </TouchableOpacity>
                        </View>
                        <FlatList
                            data={unaddedSports}
                            keyExtractor={(item) => item.id}
                            renderItem={({ item }) => (
                                <TouchableOpacity accessibilityRole="button"
                                    onPress={() => addSport(item.id)}
                                    className="flex-row items-center py-4 border-b border-gray-100 dark:border-cyber-border"
                                >
                                    <View className="w-10 h-10 bg-brand-mist rounded-full items-center justify-center mr-3">
                                        <FontAwesome name="futbol-o" size={18} color="#059669" />
                                    </View>
                                    <Text className="text-gray-800 dark:text-cyber-text font-semibold text-base">
                                        {t(`sports.${item.id.toLowerCase()}`, SPORT_MAPPING[item.id] || SPORT_MAPPING[item.name] || item.name)}
                                    </Text>
                                    <FontAwesome name="chevron-left" size={12} color="#d1d5db" style={{ marginRight: 'auto' }} />
                                </TouchableOpacity>
                            )}
                            ListEmptyComponent={
                                <View className="items-center py-8">
                                    <Text className="text-gray-400 dark:text-cyber-muted">{t('profile.allSportsAdded', 'כבר הוספת את כל ענפי הספורט הזמינים')}</Text>
                                </View>
                            }
                        />
                    </View>
                </View>
            </Modal>

            {/* City Picker Modal */}
            <Modal
                animationType="slide"
                transparent
                visible={cityModalVisible}
                onRequestClose={() => setCityModalVisible(false)}
            >
                <View className="flex-1 justify-end bg-black/50">
                    <View className="bg-white dark:bg-cyber-card rounded-t-3xl p-6" style={{ maxHeight: '60%', paddingBottom: insets.bottom + 24 }}>
                        <View className="flex-row justify-between items-center mb-4">
                            <Text className="text-xl font-bold text-gray-800 dark:text-cyber-text">{t('profile.selectCityModalTitle', 'בחרו עיר')}</Text>
                            <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('a11y.close', 'סגירה')} onPress={() => setCityModalVisible(false)}>
                                <FontAwesome name="times" size={22} color={closeIconColor} />
                            </TouchableOpacity>
                        </View>
                        <FlatList
                            data={cities}
                            keyExtractor={(item) => item}
                            renderItem={({ item }) => (
                                <TouchableOpacity accessibilityRole="button"
                                    onPress={() => {
                                        setForm(prev => ({ ...prev, city: item }));
                                        setCityModalVisible(false);
                                    }}
                                    className="py-4 border-b border-gray-100 dark:border-cyber-border"
                                >
                                    <Text className={`text-lg text-right ${form.city === item ? 'text-brand font-bold' : 'text-gray-800 dark:text-cyber-text'}`}>
                                        {item}
                                    </Text>
                                </TouchableOpacity>
                            )}
                            ListEmptyComponent={
                                <View className="items-center py-8">
                                    <ActivityIndicator size="small" color="#059669" />
                                </View>
                            }
                        />
                    </View>
                </View>
            </Modal>
        </SafeAreaView>
    );
}
