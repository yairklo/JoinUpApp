import React, { useCallback, useEffect, useState } from 'react';
import { View, Text, FlatList, TouchableOpacity, Pressable, ActivityIndicator, RefreshControl } from 'react-native';
import { useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuth } from '@clerk/clerk-expo';
import { Image } from 'expo-image';
import FontAwesome from '@expo/vector-icons/FontAwesome';
import BackButton from '@/components/ui/BackButton';
import FieldPhotoViewer from '@/components/fields/FieldPhotoViewer';
import {
    fieldPhotosApi,
    fieldPhotoSrc,
    type ReportedFieldPhoto,
    type FieldPhotoReportReason,
} from '@/services/api/fieldPhotos';
import { appAlert } from '@/i18n/appAlert';

const REASON_LABELS: Record<FieldPhotoReportReason, string> = {
    PEOPLE: 'אנשים שאפשר לזהות',
    INAPPROPRIATE: 'תוכן לא הולם',
    WRONG_PLACE: 'לא המגרש הנכון',
    OTHER: 'אחר',
};

/**
 * Admin queue of published field photos that users reported (gated by app/admin/_layout.tsx).
 * "Restore" leaves the photo up (and shows it again if 3+ reports had auto-hidden it); "Remove"
 * deletes it. Mirrors next_app's ReportedFieldPhotosPanel; Hebrew only like the rest of admin.
 */
export default function AdminReportedPhotosScreen() {
    const router = useRouter();
    const { getToken } = useAuth();
    const [entries, setEntries] = useState<ReportedFieldPhoto[]>([]);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [busyId, setBusyId] = useState<string | null>(null);
    const [viewing, setViewing] = useState<ReportedFieldPhoto | null>(null);

    const load = useCallback(async () => {
        try {
            const token = await getToken();
            if (!token) {
                // No session: say so instead of showing an empty (or stale) queue. The finally
                // below clears loading/refreshing.
                setEntries([]);
                setError('נדרש להתחבר מחדש');
                return;
            }
            setEntries(await fieldPhotosApi.listReports(token));
            setError(null);
        } catch (e) {
            setError(e instanceof Error ? e.message : 'טעינת הדיווחים נכשלה');
        } finally {
            setLoading(false);
            setRefreshing(false);
        }
    }, [getToken]);

    useEffect(() => {
        void load();
    }, [load]);

    const act = async (entry: ReportedFieldPhoto, action: 'restore' | 'remove') => {
        setBusyId(entry.photo.id);
        try {
            const token = await getToken();
            if (!token) throw new Error('נדרש להתחבר מחדש');
            if (action === 'remove') await fieldPhotosApi.remove(entry.photo.field.id, entry.photo.id, token);
            else await fieldPhotosApi.resolveReports(entry.photo.id, token);
            setError(null);
            await load();
        } catch (e) {
            setError(e instanceof Error ? e.message : action === 'remove' ? 'הסרת התמונה נכשלה' : 'שחזור התמונה נכשל');
        } finally {
            setBusyId(null);
        }
    };

    const confirmRemove = (entry: ReportedFieldPhoto) => {
        appAlert('הסרת תמונה', `התמונה תוסר מהמגרש "${entry.photo.field.name}" ותימחק, יחד עם הדיווחים עליה.`, [
            { text: 'ביטול', style: 'cancel' },
            { text: 'הסרה', style: 'destructive', onPress: () => void act(entry, 'remove') },
        ]);
    };

    return (
        <SafeAreaView edges={['top']} className="flex-1 bg-white">
            <View className="flex-row items-center px-4 py-3 bg-white border-b border-gray-100">
                <BackButton className="me-3" />
                <Text className="text-xl font-bold text-gray-900 flex-1" numberOfLines={1} accessibilityRole="header">
                    תמונות שדווחו
                </Text>
                {entries.length > 0 ? (
                    <View className="px-2.5 py-0.5 rounded-full bg-red-500">
                        <Text className="text-white text-xs font-bold">{entries.length}</Text>
                    </View>
                ) : null}
            </View>

            {error ? (
                <View className="mx-4 mt-3 p-3 rounded-xl bg-red-50" accessibilityLiveRegion="polite">
                    <Text className="text-red-700 text-sm">{error}</Text>
                </View>
            ) : null}

            {loading ? (
                <View className="flex-1 items-center justify-center">
                    <ActivityIndicator size="large" color="#059669" />
                </View>
            ) : (
                <FlatList
                    data={entries}
                    keyExtractor={(e) => e.photo.id}
                    contentContainerStyle={{ padding: 16, gap: 12, flexGrow: 1 }}
                    refreshControl={
                        <RefreshControl
                            refreshing={refreshing}
                            onRefresh={() => {
                                setRefreshing(true);
                                void load();
                            }}
                            tintColor="#059669"
                        />
                    }
                    ListEmptyComponent={
                        <View className="flex-1 items-center justify-center py-16">
                            <FontAwesome name="check-circle" size={36} color="#a7f3d0" />
                            <Text className="text-gray-500 mt-3">אין תמונות שדווחו</Text>
                        </View>
                    }
                    renderItem={({ item }) => {
                        const busy = busyId === item.photo.id;
                        return (
                            <View className="bg-gray-50 border border-gray-200 rounded-xl overflow-hidden">
                                <Pressable
                                    onPress={() => setViewing(item)}
                                    accessibilityRole="imagebutton"
                                    accessibilityLabel={`תמונה שדווחה במגרש ${item.photo.field.name}`}
                                    accessibilityHint="הקשה פותחת את התמונה במסך מלא"
                                >
                                    <Image
                                        source={{ uri: fieldPhotoSrc(item.photo.url, 800) }}
                                        style={{ width: '100%', height: 180, backgroundColor: '#e5e7eb' }}
                                        contentFit="cover"
                                        transition={150}
                                        recyclingKey={item.photo.id}
                                        accessibilityIgnoresInvertColors
                                    />
                                </Pressable>
                                <View className="p-3">
                                    <TouchableOpacity
                                        onPress={() => router.push(`/field/${item.photo.field.id}`)}
                                        accessibilityRole="link"
                                    >
                                        <Text className="font-bold text-gray-900">{item.photo.field.name}</Text>
                                    </TouchableOpacity>
                                    <Text className="text-gray-500 text-xs mt-0.5">
                                        {item.count === 1 ? 'דיווח אחד' : `${item.count} דיווחים`}
                                    </Text>
                                    {item.hidden ? (
                                        <Text className="text-amber-700 text-xs mt-1 font-bold">מוסתרת מהציבור עד להחלטה</Text>
                                    ) : null}
                                    <Text className="text-gray-600 text-xs mt-1">
                                        {(Object.entries(item.reasons) as [FieldPhotoReportReason, number][])
                                            .map(([reason, n]) => `${REASON_LABELS[reason] ?? reason} (${n})`)
                                            .join(' · ')}
                                    </Text>
                                    <View className="flex-row mt-3" style={{ gap: 8 }}>
                                        <TouchableOpacity
                                            onPress={() => void act(item, 'restore')}
                                            disabled={busy}
                                            accessibilityRole="button"
                                            accessibilityState={{ disabled: busy }}
                                            accessibilityLabel={`${item.hidden ? 'שחזור' : 'התעלמות מהדיווחים על'} התמונה של ${item.photo.field.name}`}
                                            className={`flex-1 flex-row items-center justify-center py-3 rounded-xl ${busy ? 'bg-gray-300' : 'bg-brand'}`}
                                        >
                                            <FontAwesome name="check" size={13} color="#fff" />
                                            <Text className="text-white font-bold mx-2">{item.hidden ? 'שחזור' : 'התעלמות'}</Text>
                                        </TouchableOpacity>
                                        <TouchableOpacity
                                            onPress={() => confirmRemove(item)}
                                            disabled={busy}
                                            accessibilityRole="button"
                                            accessibilityState={{ disabled: busy }}
                                            accessibilityLabel={`הסרת התמונה של ${item.photo.field.name}`}
                                            className="flex-1 flex-row items-center justify-center py-3 rounded-xl border border-red-300 bg-white"
                                        >
                                            <FontAwesome name="trash" size={13} color="#dc2626" />
                                            <Text className="text-red-600 font-bold mx-2">הסרה</Text>
                                        </TouchableOpacity>
                                    </View>
                                </View>
                            </View>
                        );
                    }}
                />
            )}

            <FieldPhotoViewer
                visible={!!viewing}
                onClose={() => setViewing(null)}
                fieldName={viewing?.photo.field.name ?? ''}
                photos={viewing ? [{ id: viewing.photo.id, url: viewing.photo.url }] : []}
                startIndex={0}
            />
        </SafeAreaView>
    );
}
