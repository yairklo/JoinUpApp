import { View, Text, TextInput, FlatList, TouchableOpacity, ActivityIndicator, Modal, ScrollView } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import DateTimePicker from '@react-native-community/datetimepicker';
import React, { useEffect, useState, useRef, useCallback, useMemo } from 'react';
import { useRouter, useLocalSearchParams } from 'expo-router';
import { useTranslation } from 'react-i18next';
import { gamesApi, fieldsApi } from '@/services/api';
import LoadingMotif from '@/components/loading/LoadingMotif';
import { useAuth } from '@clerk/clerk-expo';
import { Game } from '@/types/game';
import FontAwesome from '@expo/vector-icons/FontAwesome';
import MaterialCommunityIcons from '@expo/vector-icons/MaterialCommunityIcons';
import * as Location from 'expo-location';
import AppBaseMap, { AppBaseMapHandle, MapMarkerRenderContext } from '@/components/map/AppBaseMap';
import GameMapMarker from '@/components/map/GameMapMarker';
import MapListToggle from '@/components/map/MapListToggle';
import FilterPill from '@/components/FilterPill';
import { MapBounds, MapMarkerItem } from '@/components/map/types';
import { getSportColorHex, getSportIconName } from '@/utils/mapSport';
import { SPORT_MAPPING, SPORT_EMOJI } from '@/utils/sports';
import SafeImage from '@/components/SafeImage';

type SearchMapPayload = { games: Game[] };

export default function SearchScreen() {
    const insets = useSafeAreaInsets();
    const { t, i18n } = useTranslation();
    const { getToken } = useAuth();
    const router = useRouter();

    const [query, setQuery] = useState('');
    const [selectedCity, setSelectedCity] = useState<string | null>(null);
    const [cities, setCities] = useState<string[]>([]);

    const [games, setGames] = useState<Game[]>([]);
    const [loading, setLoading] = useState(false);
    const [cityModalVisible, setCityModalVisible] = useState(false);
    const [userLocation, setUserLocation] = useState<{latitude: number, longitude: number} | null>(null);
    const mapRef = useRef<AppBaseMapHandle>(null);
    
    const [mapBounds, setMapBounds] = useState<MapBounds | null>(null);
    const searchTimeoutRef = useRef<any>(null);
    const [selectedFieldGames, setSelectedFieldGames] = useState<Game[] | null>(null);

    const params = useLocalSearchParams();

    const [selectedDate, setSelectedDate] = useState<Date | null>(params.date ? new Date(params.date as string) : null);
    const [showDatePicker, setShowDatePicker] = useState(false);

    const [selectedSport, setSelectedSport] = useState<string | null>((params.sport as string) || null);
    const [isMapView, setIsMapView] = useState(params.hideMap !== 'true');
    const [networkGames, setNetworkGames] = useState(false);

    const SPORTS = useMemo(() => {
        return Object.keys(SPORT_MAPPING).map(key => ({
            id: key,
            label: t('sports.' + key.toLowerCase(), SPORT_MAPPING[key])
        }));
    }, [t]);

    useEffect(() => {
        loadCities();
        performSearch();
        requestLocation();
    }, []);
    
    const requestLocation = async () => {
        try {
            const { status } = await Location.requestForegroundPermissionsAsync();
            if (status === 'granted') {
                const location = await Location.getCurrentPositionAsync({});
                setUserLocation(location.coords);
                // If map is already visible and no city selected, center on user
                if (!selectedCity) {
                    mapRef.current?.animateToRegion({
                        latitude: location.coords.latitude,
                        longitude: location.coords.longitude,
                        latitudeDelta: 0.1,
                        longitudeDelta: 0.1,
                    });
                }
            }
        } catch (error) {
            console.error("Location permission error", error);
        }
    };

    // A text search is global -- clipping it to the viewport hid results that exist in the
    // list view. Only a query-less map search follows the visible map area.
    const textQueryActive = query.trim() !== '';
    const searchBounds = isMapView && !textQueryActive ? mapBounds : null;
    const lastFitKeyRef = useRef<string | null>(null);
    const currentFitKey = textQueryActive
        ? [query.trim(), selectedSport ?? '', selectedDate?.toDateString() ?? '', networkGames ? '1' : ''].join('|')
        : null;
    // Fit key of the text search whose results are currently in `games` -- the map only frames
    // pins once this matches, never the previous query's results while typing / in flight.
    const [resultsFitKey, setResultsFitKey] = useState<string | null>(null);

    useEffect(() => {
        // Debounce search when bounds change
        if (searchTimeoutRef.current) {
            clearTimeout(searchTimeoutRef.current);
        }
        searchTimeoutRef.current = setTimeout(() => {
            performSearch();
        }, 500);
        return () => {
            if (searchTimeoutRef.current) clearTimeout(searchTimeoutRef.current);
        }
    }, [selectedCity, selectedDate, selectedSport, searchBounds, query, networkGames, isMapView]);

    const loadCities = async () => {
        try {
            const cityList = await fieldsApi.getCities();
            setCities(cityList);
        } catch (error) {
            console.error("Failed to load cities", error);
        }
    };

    const performSearch = async () => {
        setLoading(true);
        try {
            const token = await getToken();
            const params = new URLSearchParams();
            if (query) params.append('q', query);
            // The city chip is only shown in list view (the map is already viewport-scoped),
            // so don't let a city chosen earlier keep silently filtering map results with no
            // way to see or clear it.
            if (selectedCity && !isMapView) params.append('city', selectedCity);
            if (networkGames) params.append('networkGames', 'true');
            if (searchBounds) {
                params.append('minLat', searchBounds.minLat.toString());
                params.append('maxLat', searchBounds.maxLat.toString());
                params.append('minLng', searchBounds.minLng.toString());
                params.append('maxLng', searchBounds.maxLng.toString());
            }
            if (selectedSport) {
                params.append('sport', selectedSport);
            }
            
            let targetDateStr = '';
            if (selectedDate) {
                const year = selectedDate.getFullYear();
                const month = String(selectedDate.getMonth() + 1).padStart(2, '0');
                const day = String(selectedDate.getDate()).padStart(2, '0');
                targetDateStr = `${year}-${month}-${day}`;
                params.append('date', targetDateStr);
            }

            const results = await gamesApi.search(params, token || undefined);
            
            const now = new Date();
            let finalGames = results;
            
            if (!selectedDate) {
                // If no specific date selected, only show upcoming games for the next 7 days
                const nextWeek = new Date(now);
                nextWeek.setDate(nextWeek.getDate() + 7);
                
                finalGames = finalGames.filter(game => {
                    if (!game.date) return true;
                    
                    // Robust local date parsing that works across all JS engines (Hermes/JSC/V8)
                    const [year, month, day] = game.date.split('-').map(Number);
                    const [hours, minutes] = (game.time || '00:00').split(':').map(Number);
                    const gameDateTime = new Date(year, month - 1, day, hours, minutes, 0);
                    
                    if (game.duration) {
                        gameDateTime.setMinutes(gameDateTime.getMinutes() + game.duration);
                    } else {
                        gameDateTime.setHours(gameDateTime.getHours() + 2); // Default 2 hours
                    }
                    return gameDateTime > now && gameDateTime <= nextWeek;
                });
            } else {
                // Keep all games for the selected date, regardless of time
                finalGames = finalGames.filter(g => g.date === targetDateStr);
            }
            
            // Explicit local filter for city, to ensure the list never shows items from other
            // cities even if the backend search is fuzzy -- only in list view, matching the
            // city chip's own visibility (see the `!isMapView` guard above).
            if (selectedCity && !isMapView) {
                finalGames = finalGames.filter(g => {
                    const loc = g.field?.location || g.fieldLocation || '';
                    const city = g.field?.city || g.city || '';
                    return city === selectedCity || loc.includes(selectedCity);
                });
            }

            setGames(finalGames);
            setResultsFitKey(currentFitKey);
        } catch (error) {
            console.error("Search failed", error);
        } finally {
            setLoading(false);
        }
    };
    
    const translateCity = (city: string) => {
        if (i18n.language !== 'en') return city;
        const map: Record<string, string> = {
            'תל אביב-יפו': 'Tel Aviv-Yafo',
            'תל אביב': 'Tel Aviv',
            'ירושלים': 'Jerusalem',
            'חיפה': 'Haifa',
            'ראשון לציון': 'Rishon LeZion',
            'פתח תקווה': 'Petah Tikva',
            'אשדוד': 'Ashdod',
            'נתניה': 'Netanya',
            'באר שבע': 'Beer Sheva',
            'חולון': 'Holon',
            'רמת גן': 'Ramat Gan',
            'הרצליה': 'Herzliya',
            'רעננה': 'Raanana',
            'כפר סבא': 'Kfar Saba',
            'אילת': 'Eilat',
            'רחובות': 'Rehovot',
            'מודיעין': 'Modiin'
        };
        return map[city] || city;
    };

    const renderGameItem = useCallback(({ item }: { item: Game }) => (
        <TouchableOpacity accessibilityRole="button"
            className="flex-row bg-white dark:bg-cyber-card p-4 mb-3 rounded-2xl mx-4 shadow-sm"
            onPress={() => router.push(`/game/${item.id}`)}
        >
            <View className="w-16 h-16 rounded-xl items-center justify-center mr-4" style={{ backgroundColor: getSportColorHex(item.sport) + '20' }}>
                <MaterialCommunityIcons name={getSportIconName(item.sport) as any} size={28} color={getSportColorHex(item.sport)} />
            </View>
            <View className="flex-1 justify-center">
                <Text className="text-lg font-bold text-gray-800 dark:text-cyber-text mb-1">{item.field?.name || item.fieldName || t("search.game")}</Text>
                <Text className="text-gray-500 dark:text-cyber-muted text-sm mb-1">
                    {new Date(item.date).toLocaleDateString(i18n.language === 'en' ? 'en-US' : 'he-IL')} {t('search.atTime', 'בשעה')} {item.time}
                </Text>
                <View className="flex-row items-center">
                    <FontAwesome name="map-marker" size={12} color="#6b7280" style={{ marginRight: 4 }} />
                    <Text className="text-gray-500 dark:text-cyber-muted text-xs">{item.field?.location || item.fieldLocation || t("search.unknownLocation")}</Text>
                </View>
            </View>
            <View className="items-end justify-center">
                <View className={`px-2 py-1 rounded-full ${(item.currentPlayers >= item.maxPlayers) ? 'bg-red-100' : 'bg-green-100'}`}>
                    <Text className={`text-xs font-bold ${(item.currentPlayers >= item.maxPlayers) ? 'text-red-600 dark:text-red-400' : 'text-green-600'}`}>
                        {item.currentPlayers}/{item.maxPlayers}
                    </Text>
                </View>
            </View>
        </TouchableOpacity>
    ), [i18n.language, t, router]);

    const groupedMapGames = useMemo(() => {
        return Object.values(games.reduce((acc, game) => {
            const lat = game.customLat || game.fieldLat || game.field?.lat;
            const lng = game.customLng || game.fieldLng || game.field?.lng;
            if (!lat || !lng) return acc;
            const key = `${lat},${lng}`;
            if (!acc[key]) acc[key] = [];
            acc[key].push(game);
            return acc;
        }, {} as Record<string, Game[]>));
    }, [games]);

    const searchMapMarkers = useMemo<MapMarkerItem<SearchMapPayload>[]>(() => {
        return groupedMapGames.map((group) => {
            const firstGame = group[0];
            const lat = firstGame.customLat || firstGame.fieldLat || firstGame.field?.lat!;
            const lng = firstGame.customLng || firstGame.fieldLng || firstGame.field?.lng!;
            return {
                id: `game-${firstGame.id}`,
                latitude: lat,
                longitude: lng,
                payload: { games: group },
                sportTags: [...new Set(group.map((g) => (g.sport || '').toUpperCase()).filter(Boolean))],
            };
        });
    }, [groupedMapGames]);

    const renderSearchMapMarker = useCallback((ctx: MapMarkerRenderContext<SearchMapPayload>) => {
        const { item, animateToCoordinate } = ctx;
        return (
            <GameMapMarker
                key={item.id}
                group={item.payload.games}
                onPress={setSelectedFieldGames}
                onAnimateTo={(lat, lng) => animateToCoordinate({ latitude: lat, longitude: lng })}
            />
        );
    }, []);

    const handleMapBoundsChange = useCallback((bounds: MapBounds) => {
        setMapBounds(bounds);
    }, []);

    // While a text search is active in map view, frame all result pins once per search
    // (the results can be anywhere, not just in the current viewport).
    useEffect(() => {
        if (!isMapView || !textQueryActive) {
            lastFitKeyRef.current = null;
            return;
        }
        const fitKey = resultsFitKey;
        if (loading || !fitKey || fitKey !== currentFitKey || searchMapMarkers.length === 0) return;
        if (lastFitKeyRef.current === fitKey) return;
        lastFitKeyRef.current = fitKey;
        const lats = searchMapMarkers.map((m) => Number(m.latitude));
        const lngs = searchMapMarkers.map((m) => Number(m.longitude));
        const minLat = Math.min(...lats);
        const maxLat = Math.max(...lats);
        const minLng = Math.min(...lngs);
        const maxLng = Math.max(...lngs);
        mapRef.current?.animateToRegion({
            latitude: (minLat + maxLat) / 2,
            longitude: (minLng + maxLng) / 2,
            latitudeDelta: Math.max((maxLat - minLat) * 1.4, 0.02),
            longitudeDelta: Math.max((maxLng - minLng) * 1.4, 0.02),
        });
    }, [isMapView, textQueryActive, loading, searchMapMarkers, resultsFitKey, currentFitKey]);

    const pinnedGamesCount = useMemo(
        () => groupedMapGames.reduce((sum, group) => sum + group.length, 0),
        [groupedMapGames]
    );
    let mapSearchNotice: string | null = null;
    if (textQueryActive && !loading && resultsFitKey === currentFitKey) {
        if (games.length === 0) mapSearchNotice = t('search.mapNoResults', 'לא נמצאו משחקים לחיפוש הזה');
        else if (pinnedGamesCount === 0) mapSearchNotice = t('search.mapNoLocations', 'לתוצאות החיפוש אין מיקום על המפה');
        else if (pinnedGamesCount < games.length) {
            mapSearchNotice = t('search.mapSomeWithoutLocation', '{{count}} מהתוצאות ללא מיקום על המפה', { count: games.length - pinnedGamesCount });
        }
    }

    return (
        <View className="flex-1 bg-gray-50 dark:bg-cyber-bg">
            {/* Mode Switch: Large Segmented Control ABOVE the Search Bar */}
            <MapListToggle isMapView={isMapView} onChange={setIsMapView} />

            {/* Search Header */}
            <View className="px-4 pt-3 mb-4">
                <View className="flex-row items-center bg-white dark:bg-cyber-card p-3 rounded-xl shadow-sm border border-gray-100 dark:border-cyber-border mb-3">
                    <FontAwesome name="search" size={16} color="#9ca3af" style={{ marginRight: 10 }} />
                    <TextInput
                        placeholder={t("search.placeholder")}
                        value={query}
                        onChangeText={setQuery}
                        onSubmitEditing={performSearch}
                        className="flex-1 text-base text-gray-800 dark:text-cyber-text"
                        returnKeyType="search"
                    />
                </View>

                {/* Filter Chips */}
                <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    className="-mx-4 flex-row"
                    contentContainerStyle={{ paddingHorizontal: 16 }}
                >
                    <TouchableOpacity accessibilityRole="button"
                        onPress={() => setNetworkGames(!networkGames)}
                        className={`mr-2 px-4 py-2 rounded-full border ${networkGames ? 'bg-brand border-brand' : 'bg-white dark:bg-cyber-card border-gray-300 dark:border-cyber-border'}`}
                    >
                        <View className="flex-row items-center">
                            <FontAwesome name="users" size={12} color={networkGames ? "white" : "#4b5563"} style={{ marginRight: 6 }} />
                            <Text className={`font-medium ${networkGames ? 'text-white' : 'text-gray-600 dark:text-cyber-muted'}`}>
                                {t("search.networkGames", "רשת המכרים")}
                            </Text>
                        </View>
                    </TouchableOpacity>

                    <TouchableOpacity accessibilityRole="button"
                        onPress={() => {
                            if (selectedDate) {
                                setSelectedDate(null);
                            } else {
                                setShowDatePicker(true);
                            }
                        }}
                        className={`mr-2 px-4 py-2 rounded-full border flex-row items-center ${selectedDate ? 'bg-brand border-brand' : 'bg-white dark:bg-cyber-card border-gray-300 dark:border-cyber-border'}`}
                    >
                        <Text className={`font-medium ${selectedDate ? 'text-white' : 'text-gray-600 dark:text-cyber-muted'}`}>
                            {selectedDate ? selectedDate.toLocaleDateString(i18n.language === 'en' ? 'en-US' : 'he-IL') : t("search.upcomingWeek", "השבוע הקרוב")}
                        </Text>
                        {selectedDate && <FontAwesome name="times" size={12} color="white" style={{ marginLeft: 6 }} />}
                    </TouchableOpacity>

                    {/* City filter only makes sense in list view -- the map is already viewport-scoped */}
                    {!isMapView && (
                        <TouchableOpacity accessibilityRole="button"
                            onPress={() => setCityModalVisible(true)}
                            className={`mr-2 px-4 py-2 rounded-full border ${selectedCity ? 'bg-brand border-brand' : 'bg-white dark:bg-cyber-card border-gray-300 dark:border-cyber-border'}`}
                        >
                            <Text className={`font-medium ${selectedCity ? 'text-white' : 'text-gray-600 dark:text-cyber-muted'}`}>
                                {selectedCity ? translateCity(selectedCity) : t("search.allCities", "כל הערים")} ▾
                            </Text>
                        </TouchableOpacity>
                    )}
                </ScrollView>

                {showDatePicker && (
                    <DateTimePicker
                        value={selectedDate || new Date()}
                        mode="date"
                        display="default"
                        onChange={(event, date) => {
                            setShowDatePicker(false);
                            if (date && event.type !== 'dismissed') {
                                setSelectedDate(date);
                            }
                        }}
                    />
                )}

                {/* Sport Filter Pills -- same inline chips as the fields directory, not a picker modal */}
                <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    className="-mx-4 mt-2 flex-row"
                    contentContainerStyle={{ paddingHorizontal: 16, alignItems: 'center' }}
                >
                    <FilterPill
                        label={t('sports.all', 'הכל')}
                        selected={!selectedSport}
                        onPress={() => setSelectedSport(null)}
                        size="sm"
                    />
                    {SPORTS.map((sport) => (
                        <FilterPill
                            key={sport.id}
                            label={SPORT_EMOJI[sport.id] ? `${SPORT_EMOJI[sport.id]} ${sport.label}` : sport.label}
                            selected={selectedSport === sport.id}
                            onPress={() => setSelectedSport(sport.id)}
                            size="sm"
                        />
                    ))}
                </ScrollView>
            </View>

            {/* Results */}
            {isMapView ? (
                <View className="flex-1">
                    <AppBaseMap
                        ref={mapRef}
                        markers={searchMapMarkers}
                        renderMarker={renderSearchMapMarker}
                        onBoundsChange={handleMapBoundsChange}
                        boundsDebounceMs={500}
                        loading={loading}
                        initialRegion={{
                            latitude: userLocation?.latitude || 32.0853,
                            longitude: userLocation?.longitude || 34.7818,
                            latitudeDelta: 0.1,
                            longitudeDelta: 0.1,
                        }}
                    />
                    {mapSearchNotice && (
                        <View
                            pointerEvents="none"
                            style={{ position: 'absolute', top: 12, left: 16, right: 16, alignItems: 'center' }}
                        >
                            <View className="bg-white dark:bg-cyber-card px-4 py-2 rounded-xl shadow-sm">
                                <Text className="text-gray-700 dark:text-cyber-text text-sm text-center">{mapSearchNotice}</Text>
                            </View>
                        </View>
                    )}

                    {/* Games Modal for Map Markers */}
                    <Modal
                        visible={!!selectedFieldGames}
                        transparent={true}
                        animationType="slide"
                        onRequestClose={() => setSelectedFieldGames(null)}
                    >
                        <View className="flex-1 justify-end bg-black/50">
                            <View className="bg-white dark:bg-cyber-card rounded-t-3xl p-5 max-h-[80%]" style={{ paddingBottom: insets.bottom + 20 }}>
                                {/* Field header -- same visual language as the fields map's preview card */}
                                <View className="flex-row items-center mb-4">
                                    {selectedFieldGames?.[0]?.field?.image ? (
                                        <SafeImage
                                            source={{ uri: selectedFieldGames[0].field.image }}
                                            style={{ width: 52, height: 52, borderRadius: 14, backgroundColor: '#f3f4f6' }}
                                        />
                                    ) : (
                                        <View
                                            style={{
                                                width: 52,
                                                height: 52,
                                                borderRadius: 14,
                                                backgroundColor: getSportColorHex(selectedFieldGames?.[0]?.sport) + '18',
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                            }}
                                        >
                                            <MaterialCommunityIcons
                                                name={getSportIconName(selectedFieldGames?.[0]?.sport) as any}
                                                size={26}
                                                color={getSportColorHex(selectedFieldGames?.[0]?.sport)}
                                            />
                                        </View>
                                    )}
                                    <View className="flex-1 mx-3">
                                        <Text className="text-base font-bold text-gray-900 dark:text-cyber-text text-right" numberOfLines={1}>
                                            {selectedFieldGames?.[0]?.field?.name || selectedFieldGames?.[0]?.fieldName || t('search.gamesAtField', 'משחקים במגרש')}
                                        </Text>
                                        <View className="flex-row items-center justify-end mt-1">
                                            <Text className="text-xs text-gray-500 dark:text-cyber-muted" numberOfLines={1}>
                                                {selectedFieldGames?.[0]?.field?.location || selectedFieldGames?.[0]?.fieldLocation || selectedFieldGames?.[0]?.field?.city || ''}
                                            </Text>
                                            <FontAwesome name="map-marker" size={11} color="#9ca3af" style={{ marginLeft: 4 }} />
                                        </View>
                                    </View>
                                    <TouchableOpacity
                                        onPress={() => setSelectedFieldGames(null)}
                                        style={{ width: 30, height: 30, borderRadius: 15, backgroundColor: '#f3f4f6', alignItems: 'center', justifyContent: 'center' }}
                                        accessibilityRole="button"
                                        accessibilityLabel="Close"
                                        hitSlop={{ top: 10, right: 10, bottom: 10, left: 10 }}
                                    >
                                        <FontAwesome name="times" size={13} color="#6b7280" />
                                    </TouchableOpacity>
                                </View>
                                {(selectedFieldGames?.[0]?.field?.id || selectedFieldGames?.[0]?.fieldId) && (
                                    <TouchableOpacity accessibilityRole="button"
                                        className="flex-row items-center justify-center bg-brand-mist dark:bg-brand-ink border border-brand-pale py-2.5 rounded-xl mb-4"
                                        onPress={() => {
                                            const fid = selectedFieldGames?.[0]?.field?.id || selectedFieldGames?.[0]?.fieldId;
                                            setSelectedFieldGames(null);
                                            router.push(`/field/${fid}`);
                                        }}
                                    >
                                        <MaterialCommunityIcons name="chart-bar" size={16} color="#059669" style={{ marginRight: 6 }} />
                                        <Text className="text-brand-dark dark:text-brand-light font-bold text-sm">{t('field.viewProfile', 'לפרופיל המגרש')}</Text>
                                    </TouchableOpacity>
                                )}
                                <FlatList
                                    showsVerticalScrollIndicator={false}
                                    data={selectedFieldGames}
                                    keyExtractor={(game) => game.id}
                                    renderItem={({ item: game }) => (
                                        <TouchableOpacity accessibilityRole="button" 
                                            className="bg-gray-50 dark:bg-cyber-bg p-4 rounded-2xl mb-3 border border-gray-100 dark:border-cyber-border flex-row justify-between items-center"
                                            onPress={() => {
                                                setSelectedFieldGames(null);
                                                router.push(`/game/${game.id}`);
                                            }}
                                        >
                                            <View className="bg-brand-pale dark:bg-brand-ink p-2 rounded-full">
                                                <MaterialCommunityIcons name="chevron-left" size={24} color="#059669" />
                                            </View>
                                            <View className="flex-1 items-end mr-3">
                                                <Text className="text-base font-bold text-gray-800 dark:text-cyber-text text-right">{game.title || t('search.game', 'משחק')}</Text>
                                                <Text className="text-sm text-gray-500 dark:text-cyber-muted text-right mt-1">
                                                    {new Date(game.date).toLocaleDateString(i18n.language === 'en' ? 'en-US' : 'he-IL')} {t('search.atTime', 'בשעה')} {game.time}
                                                </Text>
                                                <View className="flex-row items-center justify-end mt-2">
                                                    <Text className="text-xs text-brand dark:text-brand-light font-medium ml-1">
                                                        {SPORTS.find(s => s.id === game.sport)?.label || game.sport}
                                                    </Text>
                                                    <MaterialCommunityIcons name={getSportIconName(game.sport) as any} size={12} color="#059669" />
                                                </View>
                                            </View>
                                        </TouchableOpacity>
                                    )}
                                />
                            </View>
                        </View>
                    </Modal>
                </View>
            ) : (
                <FlatList
                    data={games}
                    keyExtractor={(item) => item.id}
                    renderItem={renderGameItem}
                    contentContainerStyle={{ paddingBottom: 20 }}
                    ListEmptyComponent={
                        <View className="items-center mt-10">
                            {loading ? (
                                <LoadingMotif id="dribble" />
                            ) : (
                                <Text className="text-gray-400 dark:text-cyber-muted">{t('search.noGamesFound')}</Text>
                            )}
                        </View>
                    }
                />
            )}

            {/* City Selection Modal */}
            <Modal
                animationType="slide"
                transparent={true}
                visible={cityModalVisible}
                onRequestClose={() => setCityModalVisible(false)}
            >
                <View className="flex-1 justify-end bg-black/50">
                    <View className="bg-white dark:bg-cyber-card rounded-t-3xl p-6 h-[50%]" style={{ paddingBottom: insets.bottom + 24 }}>
                        <View className="flex-row justify-between items-center mb-4">
                            <Text className="text-xl font-bold text-gray-900 dark:text-cyber-text">{t('search.selectCity')}</Text>
                            <TouchableOpacity accessibilityRole="button" onPress={() => setCityModalVisible(false)}>
                                <Text className="text-brand dark:text-brand-light font-bold">{t('search.close')}</Text>
                            </TouchableOpacity>
                        </View>
                        <FlatList
                            data={[t("search.allCities"), ...cities]}
                            keyExtractor={(item) => item}
                            renderItem={({ item }) => (
                                <TouchableOpacity accessibilityRole="button"
                                    className="py-4 border-b border-gray-100 dark:border-cyber-border"
                                    onPress={() => {
                                        setSelectedCity(item === t("search.allCities") ? null : item);
                                        setCityModalVisible(false);
                                    }}
                                >
                                    <Text className={`text-lg ${selectedCity === item ? 'text-brand dark:text-brand-light font-bold' : (item === t("search.allCities") && !selectedCity ? 'text-brand dark:text-brand-light font-bold' : 'text-gray-800 dark:text-cyber-text')}`}>
                                        {item === t("search.allCities") ? item : translateCity(item)}
                                    </Text>
                                </TouchableOpacity>
                            )}
                        />
                    </View>
                </View>
            </Modal>
        </View>
    );
}
