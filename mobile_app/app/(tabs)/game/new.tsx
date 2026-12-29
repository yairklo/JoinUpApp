import { View, Text, TextInput, ScrollView, TouchableOpacity, Switch, ActivityIndicator, Modal, Platform } from 'react-native';
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useRouter, Stack, useLocalSearchParams } from 'expo-router';
import { useAuth, useUser } from '@clerk/clerk-expo';
import { gamesApi, fieldsApi, usersApi, seriesApi } from '@/services/api';
import LoadingMotif from '@/components/loading/LoadingMotif';
import type { Field } from '@/services/api/fields';
import FontAwesome from '@expo/vector-icons/FontAwesome';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useTranslation } from 'react-i18next';
import { formatJerusalemDate, formatJerusalemTime, pickerToJerusalemUTC } from '@/utils/timezone';
import { SPORT_MAPPING } from '@/utils/sports';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AppBaseMap, { AppBaseMapHandle, MapMarkerRenderContext } from '@/components/map/AppBaseMap';
import FieldMapMarker from '@/components/map/FieldMapMarker';
import CustomPointMarker from '@/components/map/CustomPointMarker';
import { DEFAULT_MAP_REGION, MapBounds, MapCoordinate, MapMarkerItem, MapRegion, regionToBounds } from '@/components/map/types';
import { getFieldSportTags } from '@/utils/mapSport';
import * as Location from 'expo-location';
import { regionFromCoordinate, resolveInitialMapRegion } from '@/utils/mapRegion';
import SuggestFieldModal from '@/components/SuggestFieldModal';
import FriendsOnlyLinkPolicyPicker from '@/components/FriendsOnlyLinkPolicyPicker';
import type { FriendsOnlyLinkPolicy } from '@/types/game';
import SafeImage from '@/components/SafeImage';
import { appAlert } from '@/i18n/appAlert';
import { formatDate, formatTimeOfDay } from '@/utils/dateLocale';
import { orderFieldsWithSelectedFirst } from '@/utils/orderFields';
import DurationPickerModal from '@/components/DurationPickerModal';
import { formatDurationHM } from '@/utils/gameFormInput';
import { useWholeNumberInput } from '@/hooks/useWholeNumberInput';

function filterFieldsWithCoords(fields: Field[]): Field[] {
    return fields.filter((f) => f.lat != null && f.lng != null);
}

function filterFieldsInBounds(fields: Field[], bounds: MapBounds): Field[] {
    return filterFieldsWithCoords(fields).filter(
        (f) =>
            f.lat! >= bounds.minLat &&
            f.lat! <= bounds.maxLat &&
            f.lng! >= bounds.minLng &&
            f.lng! <= bounds.maxLng
    );
}

function getInitialGameTime() {
    const d = new Date();
    d.setHours(d.getHours() + 1);
    d.setMinutes(0, 0, 0);
    return d;
}

export default function NewGameScreen() {
    const { t, i18n } = useTranslation();
    const { getToken } = useAuth();
    const { user } = useUser();
    const router = useRouter();
    const params = useLocalSearchParams<{ fieldId?: string; seriesId?: string; mode?: string }>();
    const prefilledFieldId = params.fieldId;
    const prefilledSeriesId = params.seriesId;
    const insets = useSafeAreaInsets();

    const [cities, setCities] = useState<string[]>([]);
    const [fields, setFields] = useState<any[]>([]);
    const [fieldsLoading, setFieldsLoading] = useState(false);
    const [loading, setLoading] = useState(false);
    const [submitting, setSubmitting] = useState(false);

    // Friends State
    const [friends, setFriends] = useState<any[]>([]);
    const [invitedParticipantIds, setInvitedParticipantIds] = useState<string[]>([]);
    const [searchFriendQuery, setSearchFriendQuery] = useState('');

    // Form State
    const [sport, setSport] = useState('SOCCER');
    // 'group' = create the first game, then land on it with the existing create-group sheet open.
    const [createMode, setCreateMode] = useState<'single' | 'group'>(params.mode === 'group' ? 'group' : 'single');
    const [title, setTitle] = useState('');
    // Hours as a number -- the unit the API stores. Chosen and shown as H:MM (2.5 -> "2:30").
    const [duration, setDuration] = useState(1);
    const [showDurationPicker, setShowDurationPicker] = useState(false);
    const [teamSize, setTeamSize] = useState('');

    const [selectedCity, setSelectedCity] = useState('');
    const [selectedField, setSelectedField] = useState<any>(null);
    const orderedFields = useMemo(() => orderFieldsWithSelectedFirst(fields, selectedField), [fields, selectedField]);
    const [date, setDate] = useState(new Date());
    const [time, setTime] = useState(getInitialGameTime);
    const [maxPlayers, setMaxPlayers] = useState('14');
    const [price, setPrice] = useState('0');
    // Integer-only fields: a typed "." or "," is rejected and the digits after it ignored (see nextWholeNumberInput).
    const onMaxPlayersChange = useWholeNumberInput(maxPlayers, setMaxPlayers);
    const onTeamSizeChange = useWholeNumberInput(teamSize, setTeamSize);
    // Price also accepts a pasted "1,000" as a thousands separator.
    const onPriceChange = useWholeNumberInput(price, setPrice, { allowThousands: true });
    const [description, setDescription] = useState('');
    const [welcomeMessage, setWelcomeMessage] = useState('');
    const [whatsappLink, setWhatsappLink] = useState('');
    const [isPrivate, setIsPrivate] = useState(false);
    const [friendsOnlyLinkPolicy, setFriendsOnlyLinkPolicy] = useState<FriendsOnlyLinkPolicy>('REQUEST_TO_JOIN');
    const [requiresApproval, setRequiresApproval] = useState(false);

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

    // Map State
    const [showMapModal, setShowMapModal] = useState(false);
    const [customPoint, setCustomPoint] = useState<MapCoordinate | null>(null);
    const [customFieldName, setCustomFieldName] = useState('');
    // "הצע מגרש חדש" -- request to the admins; the free-form map point above stays unchanged.
    const [showSuggestField, setShowSuggestField] = useState(false);
    // Address search inside the map modal (device geocoder via expo-location, no API key needed).
    const [addressQuery, setAddressQuery] = useState('');
    const [addressSearching, setAddressSearching] = useState(false);
    const [addressNotFound, setAddressNotFound] = useState(false);
    const [mapFields, setMapFields] = useState<Field[]>([]);
    const [mapLoading, setMapLoading] = useState(false);
    const [mapSelectedField, setMapSelectedField] = useState<Field | null>(null);
    const [userLocation, setUserLocation] = useState<MapCoordinate | null>(null);
    const [mapInitialRegion, setMapInitialRegion] = useState<MapRegion>(DEFAULT_MAP_REGION);
    const mapRef = useRef<AppBaseMapHandle>(null);
    const mapFetchSeqRef = useRef(0);
    const mapAbortRef = useRef<AbortController | null>(null);

    useEffect(() => {
        loadInitialData();
    }, []);

    useEffect(() => {
        if (user?.id) {
            loadFriends();
        }
    }, [user?.id]);

    const loadFriends = async () => {
        try {
            const token = await getToken();
            if (!token || !user?.id) return;
            const list = await usersApi.getFriends(user.id, token);
            setFriends(list || []);
        } catch (error) {
            console.error("Failed to load friends", error);
        }
    };

    const fetchMapFields = useCallback(async (bounds: MapBounds) => {
        const seq = ++mapFetchSeqRef.current;
        mapAbortRef.current?.abort();
        const controller = new AbortController();
        mapAbortRef.current = controller;

        setMapLoading(true);
        try {
            const results = await fieldsApi.searchMap(bounds, controller.signal);
            if (seq !== mapFetchSeqRef.current || controller.signal.aborted) return;
            setMapFields(filterFieldsWithCoords(results));
        } catch (error: any) {
            if (controller.signal.aborted || error?.name === 'AbortError') return;
            console.error('Failed to load map fields', error);
        } finally {
            if (seq === mapFetchSeqRef.current) {
                setMapLoading(false);
            }
        }
    }, []);

    const seedMapFieldsForRegion = useCallback((region: MapRegion, cachedFields: Field[]) => {
        const seeded = filterFieldsInBounds(cachedFields, regionToBounds(region));
        if (seeded.length > 0) {
            setMapFields(seeded);
        }
    }, []);

    const handleMapBoundsChange = useCallback((bounds: MapBounds) => {
        if (!showMapModal) return;
        // A bounds change well after opening that we didn't cause is the user panning/zooming:
        // from then on a late GPS fix must not yank the map away.
        const now = Date.now();
        if (now - mapOpenedAtRef.current > 1500 && now - mapProgrammaticMoveAtRef.current > 1500) {
            mapUserInteractedRef.current = true;
        }
        fetchMapFields(bounds);
    }, [showMapModal, fetchMapFields]);

    // Re-opening right after a dismissal (esp. iOS, mid slide-down) can be dropped by the native
    // Modal; track the dismissal and run a queued open once it has finished.
    const mapOpenRef = useRef(false);
    const mapDismissingRef = useRef(false);
    const pendingMapOpenRef = useRef(false);
    const dismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const mapLocationSeqRef = useRef(0);
    const mapUserInteractedRef = useRef(false);
    const mapOpenedAtRef = useRef(0);
    const mapProgrammaticMoveAtRef = useRef(0);
    const openMapModalRef = useRef<() => void>(() => {});

    const resolveUserLocationInBackground = useCallback(async (seq: number) => {
        const stillWanted = () => seq === mapLocationSeqRef.current && mapOpenRef.current && !mapUserInteractedRef.current;
        let animated = false;
        const apply = (coords: MapCoordinate) => {
            if (seq !== mapLocationSeqRef.current) return;
            setUserLocation(coords);
            // The map ref is null until the Modal content mounts: only count the move once it happened.
            if (!animated && stillWanted() && mapRef.current) {
                animated = true;
                mapProgrammaticMoveAtRef.current = Date.now();
                mapRef.current.animateToCoordinate(coords, 0.1);
            }
        };
        try {
            let perm = await Location.getForegroundPermissionsAsync();
            if (perm.status === 'undetermined') perm = await Location.requestForegroundPermissionsAsync();
            if (perm.status !== 'granted' || !stillWanted()) return;

            const last = await Location.getLastKnownPositionAsync({ maxAge: 5 * 60_000 });
            if (last) apply({ latitude: last.coords.latitude, longitude: last.coords.longitude });

            const current = await Promise.race([
                Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
                new Promise<null>((resolve) => setTimeout(() => resolve(null), 4000)),
            ]);
            if (current) apply({ latitude: current.coords.latitude, longitude: current.coords.longitude });
        } catch (error) {
            console.warn('Location lookup failed', error);
        }
    }, []);

    const openMapModal = useCallback(() => {
        if (mapOpenRef.current) return;
        if (mapDismissingRef.current) {
            pendingMapOpenRef.current = true;
            return;
        }
        mapOpenRef.current = true;
        mapUserInteractedRef.current = false;
        mapOpenedAtRef.current = Date.now();
        setMapSelectedField(selectedField);

        const region = resolveInitialMapRegion(selectedField, userLocation, DEFAULT_MAP_REGION);
        setMapInitialRegion(region);
        seedMapFieldsForRegion(region, fields);
        setShowMapModal(true);

        // The map is already up; refine the position in the background only when there is no chosen field.
        if (selectedField?.lat == null || selectedField?.lng == null) {
            mapLocationSeqRef.current += 1;
            resolveUserLocationInBackground(mapLocationSeqRef.current);
        }
    }, [selectedField, userLocation, fields, seedMapFieldsForRegion, resolveUserLocationInBackground]);

    openMapModalRef.current = openMapModal;

    const finishMapDismiss = useCallback(() => {
        if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);
        dismissTimerRef.current = null;
        mapDismissingRef.current = false;
        if (pendingMapOpenRef.current) {
            pendingMapOpenRef.current = false;
            openMapModalRef.current(); // latest render's closure, not the one from when the map was closed
        }
    }, []);

    const closeMapModal = useCallback(() => {
        if (!mapOpenRef.current) return;
        mapOpenRef.current = false;
        mapLocationSeqRef.current += 1; // drop any in-flight location result
        mapDismissingRef.current = true;
        setShowMapModal(false);
        // iOS reports the end of the slide-down via Modal onDismiss; the timer is the Android path
        // and a safety net if onDismiss never fires.
        if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);
        dismissTimerRef.current = setTimeout(finishMapDismiss, Platform.OS === 'ios' ? 900 : 350);
    }, [finishMapDismiss]);

    useEffect(() => () => {
        if (dismissTimerRef.current) clearTimeout(dismissTimerRef.current);
    }, []);

    useEffect(() => {
        if (!showMapModal) {
            mapAbortRef.current?.abort();
            mapFetchSeqRef.current += 1;
        }
    }, [showMapModal]);

    const handleSelectMapField = useCallback((field: Field) => {
        mapUserInteractedRef.current = true;
        setMapSelectedField(field);
        setCustomPoint(null);
        setCustomFieldName('');
        if (field.lat != null && field.lng != null) {
            mapRef.current?.animateToCoordinate({
                latitude: field.lat,
                longitude: field.lng,
            });
        }
    }, []);

    const gameMapMarkers = useMemo<MapMarkerItem<Field>[]>(() => {
        return mapFields
            .filter((field) => field.lat != null && field.lng != null)
            .map((field) => ({
                id: field.id,
                latitude: field.lat!,
                longitude: field.lng!,
                payload: field,
                sportTags: getFieldSportTags(field),
            }));
    }, [mapFields]);

    const renderGameFieldMarker = useCallback((ctx: MapMarkerRenderContext<Field>) => {
        const field = ctx.item.payload;
        const selected = mapSelectedField?.id === field.id;
        return (
            <FieldMapMarker
                key={ctx.item.id}
                group={[field]}
                selected={selected}
                showCallout={selected}
                onPress={() => handleSelectMapField(field)}
            />
        );
    }, [mapSelectedField?.id, handleSelectMapField]);

    const handleMapPress = useCallback((coordinate: MapCoordinate) => {
        mapUserInteractedRef.current = true;
        setCustomPoint(coordinate);
        setMapSelectedField(null);
    }, []);

    const searchAddressOnMap = useCallback(async () => {
        const query = addressQuery.trim();
        if (query.length < 2) return;
        setAddressSearching(true);
        setAddressNotFound(false);
        try {
            const results = await Location.geocodeAsync(query);
            const first = results[0];
            if (!first) {
                setAddressNotFound(true);
                return;
            }
            const coordinate = { latitude: first.latitude, longitude: first.longitude };
            mapRef.current?.animateToCoordinate(coordinate, 0.01);
            // Marks the spot like a map tap (opens the confirm sheet); tapping a listed field's
            // marker instead still selects that field as before.
            handleMapPress(coordinate);
        } catch (error) {
            console.warn('Address geocoding failed', error);
            setAddressNotFound(true);
        } finally {
            setAddressSearching(false);
        }
    }, [addressQuery, handleMapPress]);

    const confirmMapFieldSelection = useCallback(() => {
        if (!mapSelectedField) return;
        setSelectedField(mapSelectedField);
        setCustomPoint(null);
        setCustomFieldName('');
        if (mapSelectedField.city) setSelectedCity(mapSelectedField.city);
        closeMapModal();
    }, [mapSelectedField, closeMapModal]);

    const confirmCustomMapPoint = useCallback(() => {
        setSelectedField(null);
        setMapSelectedField(null);
        closeMapModal();
    }, [closeMapModal]);

    const mapBottomSheet = useMemo(() => {
        if (mapSelectedField) {
            return (
                <View className="p-4 bg-white dark:bg-cyber-card border-t border-gray-200 dark:border-cyber-border pb-10">
                    <Text className="font-bold text-lg text-center text-gray-900 dark:text-cyber-text mb-1">{mapSelectedField.name}</Text>
                    <Text className="text-gray-500 dark:text-cyber-muted text-center text-sm mb-4">
                        {mapSelectedField.location || mapSelectedField.city || t('newGame.registeredField', 'מגרש רשום')}
                    </Text>
                    <TouchableOpacity accessibilityRole="button"
                        className="bg-brand p-4 rounded-xl items-center"
                        onPress={confirmMapFieldSelection}
                    >
                        <Text className="text-white font-bold">{t('newGame.confirmField', 'אשר מגרש')}</Text>
                    </TouchableOpacity>
                </View>
            );
        }

        if (customPoint) {
            return (
                <View className="p-4 bg-white dark:bg-cyber-card border-t border-gray-200 dark:border-cyber-border pb-10">
                    <Text className="text-gray-600 dark:text-cyber-muted text-center text-sm mb-3">{t('newGame.customLocationSelected', 'מיקום מותאם אישית נבחר')}</Text>
                    <TouchableOpacity accessibilityRole="button"
                        className="bg-brand p-4 rounded-xl items-center"
                        onPress={confirmCustomMapPoint}
                    >
                        <Text className="text-white font-bold">{t('newGame.confirmLocation', 'אשר מיקום')}</Text>
                    </TouchableOpacity>
                </View>
            );
        }

        return null;
    }, [mapSelectedField, customPoint, confirmMapFieldSelection, confirmCustomMapPoint]);

    // Prefill field/location/time/duration from a series' defaults, keeping every field editable.
    const loadSeriesDefaults = async (seriesId: string, cityList: string[]) => {
        try {
            // Signed in: a friends-only group with a blocked link answers 403 to anonymous calls.
            const token = await getToken().catch(() => null);
            const series: any = await seriesApi.getById(seriesId, token || undefined);

            if (series.fieldId) {
                try {
                    const field = await fieldsApi.getById(series.fieldId);
                    setSelectedField(field);
                    if (field?.city) setSelectedCity(field.city);
                    else if (cityList.length > 0) setSelectedCity(cityList[0]);
                } catch {
                    setSelectedField({
                        id: series.fieldId,
                        name: series.fieldName || '',
                        location: series.fieldLocation || null,
                    });
                    if (cityList.length > 0) setSelectedCity(cityList[0]);
                }
            } else if (cityList.length > 0) {
                setSelectedCity(cityList[0]);
            }

            if (series.time) {
                const [hours, minutes] = String(series.time).split(':').map(Number);
                if (!Number.isNaN(hours) && !Number.isNaN(minutes)) {
                    setTime((prev) => {
                        const next = new Date(prev);
                        next.setHours(hours, minutes, 0, 0);
                        return next;
                    });
                }
            }
            if (typeof series.duration === 'number' && series.duration > 0) {
                setDuration(series.duration);
            }

            // Group-level defaults for new games. The create payload always sends these explicitly,
            // so they must be prefilled here or the group's settings would be silently overridden.
            if (typeof series.maxPlayers === 'number') setMaxPlayers(String(series.maxPlayers));
            if (typeof series.price === 'number') setPrice(String(series.price));
            if (series.sport) setSport(series.sport);
            if (typeof series.teamSize === 'number') setTeamSize(String(series.teamSize));
            if (series.welcomeMessage) setWelcomeMessage(series.welcomeMessage);
            if (typeof series.isFriendsOnly === 'boolean') setIsPrivate(series.isFriendsOnly);
            if (series.friendsOnlyLinkPolicy === 'BLOCKED') setFriendsOnlyLinkPolicy('BLOCKED');
            if (series.joinPolicy) setRequiresApproval(series.joinPolicy === 'REQUIRES_APPROVAL');
            if (typeof series.lotteryEnabled === 'boolean') setLotteryEnabled(series.lotteryEnabled);
            if (typeof series.organizerInLottery === 'boolean') setOrganizerInLottery(series.organizerInLottery);
        } catch (error) {
            console.error('Failed to load series defaults', error);
        }
    };

    const loadInitialData = async () => {
        setLoading(true);
        try {
            const cityList = await fieldsApi.getCities();
            setCities(cityList);

            if (prefilledFieldId) {
                try {
                    const field = await fieldsApi.getById(prefilledFieldId);
                    setSelectedField(field);
                    if (field?.city) setSelectedCity(field.city);
                    else if (cityList.length > 0) setSelectedCity(cityList[0]);
                } catch {
                    if (cityList.length > 0) setSelectedCity(cityList[0]);
                }
            } else if (prefilledSeriesId) {
                await loadSeriesDefaults(prefilledSeriesId, cityList);
            } else if (cityList.length > 0) {
                setSelectedCity(cityList[0]);
            }
        } catch (error) {
            console.error("Failed to load data", error);
            appAlert(t('common.error', 'שגיאה'), t('newGame.loadFieldsFailed', 'טעינת המגרשים נכשלה'));
        } finally {
            setLoading(false);
        }
    };

    // Fetch just the selected city's fields (bounded) instead of the entire
    // ~900+ row table, refetching whenever the user switches city chips.
    useEffect(() => {
        if (!selectedCity) {
            setFields([]);
            return;
        }
        let ignore = false;
        (async () => {
            setFieldsLoading(true);
            try {
                const page = await fieldsApi.getPage({ take: 200, skip: 0, city: selectedCity });
                if (!ignore) setFields(page.items);
            } catch (error) {
                console.error('Failed to load fields for city', error);
            } finally {
                if (!ignore) setFieldsLoading(false);
            }
        })();
        return () => { ignore = true; };
    }, [selectedCity]);

    const handleSubmit = async () => {
        if (!selectedField && !customPoint) {
            appAlert(t('game.validationError', 'שגיאת ולידציה'), t('newGame.mustSelectFieldOrPoint', 'אנא בחר מגרש או סמן מיקום במפה'));
            return;
        }

        // Combine Date and Time safely using local timezone components
        // Client-side validation: must be in the future
        const startDateTime = pickerToJerusalemUTC(new Date(date), time);
        if (startDateTime.getTime() <= Date.now()) {
            appAlert(
                t('game.validationError', 'שגיאת ולידציה'),
                t('game.timeMustBeInFuture', 'שעת המשחק חייבת להיות בעתיד')
            );
            return;
        }

        setSubmitting(true);
        try {
            const token = await getToken();
            if (!token) return;

            // Create combined local datetime and cast to strict UTC ISO string
            const start = startDateTime.toISOString();

            let registrationOpensAt = undefined;
            if (futureRegistration) {
                registrationOpensAt = pickerToJerusalemUTC(futureRegDate, futureRegTime).toISOString();
            }

            let friendsOnlyUntil = undefined;
            if (isPrivate && makePublicLater) {
                friendsOnlyUntil = pickerToJerusalemUTC(publicDate, publicTime).toISOString();
            }

            let lotteryAt = undefined;
            if (lotteryEnabled) {
                lotteryAt = pickerToJerusalemUTC(lotteryDate, lotteryTime).toISOString();
            }

            // Construct payload matching backend expectation
            const payload = {
                fieldId: selectedField?.id || "",
                // Reached via ?seriesId=: attach the game to that group (the server only allows the
                // organizer, a MANAGER or an admin, and 403s otherwise).
                ...(prefilledSeriesId ? { seriesId: prefilledSeriesId } : {}),
                ...(customPoint && !selectedField ? {
                    newField: {
                        name: customFieldName || t('newGame.customPoint', 'מיקום מותאם אישית'),
                        location: t('newGame.locationSelectedFromMap', 'מיקום נבחר מהמפה'),
                        type: 'open'
                    }
                } : {}),
                ...(customPoint ? { customLat: customPoint.latitude, customLng: customPoint.longitude } : {}),
                date: formatJerusalemDate(startDateTime),
                time: formatJerusalemTime(startDateTime),
                start,
                maxPlayers: parseInt(maxPlayers) || 14,
                price: parseInt(price) || 0,
                description,
                welcomeMessage,
                whatsappLink,
                isFriendsOnly: isPrivate,
                friendsOnlyLinkPolicy,
                joinPolicy: requiresApproval ? 'REQUIRES_APPROVAL' : 'INSTANT',
                sport,
                title: title || undefined,
                duration: duration > 0 ? duration : 1,
                teamSize: teamSize ? parseInt(teamSize) : undefined,
                registrationOpensAt,
                friendsOnlyUntil,
                lotteryAt,
                organizerInLottery: lotteryEnabled ? organizerInLottery : false,
                invitedParticipantIds
            };

            const result = await gamesApi.create(payload, token);
            router.replace(
                createMode === 'group' && !prefilledSeriesId
                    ? { pathname: '/game/[id]', params: { id: result.id, createGroup: '1' } }
                    : `/game/${result.id}`
            );
        } catch (error: any) {
            console.error("Create game failed", error);
            appAlert(t('common.error', 'שגיאה'), error.response?.data?.error || t('newGame.createFailed', 'יצירת המשחק נכשלה'));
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

    if (loading) {
        return (
            <View className="flex-1 justify-center items-center">
                <LoadingMotif id="pin-drop" label={t('newGame.loadingCreatingGame', 'טוען יצירת משחק…')} />
            </View>
        );
    }

    return (
        <>
            <Stack.Screen options={{ title: t('newGame.newGame', 'משחק חדש'), headerShown: true }} />
            <ScrollView
                className="flex-1 bg-gray-50 dark:bg-cyber-bg"
                contentContainerStyle={{ padding: 16, paddingBottom: Math.max(insets.bottom, 16) + 32 }}
            >

                {/* Single game vs. recurring group */}
                {!prefilledSeriesId && (
                    <View className="bg-white dark:bg-cyber-card p-4 rounded-xl mb-4 shadow-sm">
                        <View className="flex-row bg-gray-100 dark:bg-cyber-border p-1 rounded-lg">
                            {([['single', t('newGame.modeSingle', 'משחק חד-פעמי')], ['group', t('newGame.modeGroup', 'קבוצה קבועה')]] as const).map(([mode, label]) => (
                                <TouchableOpacity
                                    key={mode}
                                    testID={`new-game-mode-${mode}`}
                                    accessibilityRole="button"
                                    accessibilityState={{ selected: createMode === mode }}
                                    onPress={() => setCreateMode(mode)}
                                    className={`flex-1 py-2 rounded-md items-center ${createMode === mode ? 'bg-brand' : ''}`}
                                >
                                    <Text className={`font-bold ${createMode === mode ? 'text-white' : 'text-gray-700 dark:text-cyber-text'}`}>{label}</Text>
                                </TouchableOpacity>
                            ))}
                        </View>
                        {createMode === 'group' && (
                            <Text className="text-gray-500 dark:text-cyber-muted text-sm mt-3 text-right">
                                {t('newGame.groupHint', 'מלאו את פרטי המשחק הראשון. מיד אחרי היצירה תוכלו להגדיר את הקבוצה: משחקים שבועיים אוטומטיים או תאריכים מותאמים.')}
                            </Text>
                        )}
                    </View>
                )}

                {/* Sport Selection */}
                <View className="bg-white dark:bg-cyber-card p-4 rounded-xl mb-4 shadow-sm">
                    <Text className="text-lg font-bold mb-2 text-gray-800 dark:text-cyber-text">{t('newGame.sport')}</Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} className="flex-row" contentContainerStyle={{ paddingHorizontal: 4, gap: 8 }}>
                        {Object.keys(SPORT_MAPPING).map(s => {
                            const isSelected = sport === s;
                            return (
                                <TouchableOpacity accessibilityRole="button"
                                    key={s}
                                    onPress={() => setSport(s)}
                                    className={`px-4 py-2 rounded-full border ${isSelected ? 'bg-brand border-brand' : 'bg-white dark:bg-cyber-card border-gray-300 dark:border-cyber-border'}`}
                                >
                                    <Text className={`${isSelected ? 'text-white' : 'text-gray-700 dark:text-cyber-text'} font-medium`}>
                                        {t('sports.' + s.toLowerCase(), SPORT_MAPPING[s])}
                                    </Text>
                                </TouchableOpacity>
                            );
                        })}
                    </ScrollView>
                </View>

                {/* Title */}
                <View className="bg-white dark:bg-cyber-card p-4 rounded-xl mb-4 shadow-sm">
                    <Text className="text-lg font-bold mb-2 text-gray-800 dark:text-cyber-text">{t('newGame.title', 'כותרת המשחק (לא חובה)')}</Text>
                    <TextInput
                        testID="new-game-title"
                        value={title}
                        onChangeText={setTitle}
                        placeholder={t('newGame.titlePlaceholder', 'לדוגמה: כדורגל שישי!')}
                        className="bg-gray-100 dark:bg-cyber-border p-3 rounded-xl text-gray-900 dark:text-cyber-text"
                    />
                </View>

                {/* Field Selection */}
                <View className="bg-white dark:bg-cyber-card p-4 rounded-xl mb-4 shadow-sm">
                    <View className="flex-row justify-between items-center mb-2">
                        <Text className="text-lg font-bold text-gray-800 dark:text-cyber-text">{t('newGame.location', 'מיקום')}</Text>
                        <TouchableOpacity accessibilityRole="button" onPress={openMapModal} className="flex-row items-center gap-1.5 bg-brand-mist dark:bg-brand-ink px-3 min-h-[44px] rounded-full border border-brand-pale" hitSlop={{ top: 4, bottom: 4 }}>
                            <FontAwesome name="map-marker" size={14} color="#059669" />
                            <Text className="text-brand-dark dark:text-brand-light font-bold text-xs">{t('newGame.selectOnMap', 'בחר במפה')}</Text>
                        </TouchableOpacity>
                    </View>

                    {customPoint && !selectedField && (
                        <View className="bg-green-50 dark:bg-brand-ink p-3 rounded-lg mb-3 border border-green-200">
                            <Text className="text-green-800 font-bold mb-1">✓ {t('newGame.locationSelectedFromMap', 'מיקום נבחר מהמפה')}</Text>
                            <TextInput
                                value={customFieldName}
                                onChangeText={setCustomFieldName}
                                placeholder={t('newGame.customLocationNamePlaceholder', 'שם המיקום (אופציונלי)')}
                                className="bg-white dark:bg-cyber-card p-2 rounded border border-green-100 text-sm mt-1 text-gray-900 dark:text-cyber-text"
                            />
                            <TouchableOpacity accessibilityRole="button" onPress={() => setCustomPoint(null)} className="mt-2">
                                <Text className="text-red-500 text-xs font-bold">{t('newGame.removeSelection', 'הסר בחירה')}</Text>
                            </TouchableOpacity>
                        </View>
                    )}

                    {/* City Selector */}
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} className="mb-3" contentContainerStyle={{ paddingHorizontal: 4, gap: 8 }}>
                        {cities.map(city => (
                            <TouchableOpacity accessibilityRole="button"
                                key={city}
                                onPress={() => { setSelectedCity(city); setSelectedField(null); }}
                                className={`px-4 py-2 rounded-full border ${selectedCity === city ? 'bg-brand border-brand' : 'bg-white dark:bg-cyber-card border-gray-300 dark:border-cyber-border'}`}
                            >
                                <Text className={selectedCity === city ? 'text-white' : 'text-gray-700 dark:text-cyber-text'}>{city}</Text>
                            </TouchableOpacity>
                        ))}
                    </ScrollView>

                    <View className="flex-row items-center gap-2 mb-2">
                        <Text className="text-sm font-semibold text-gray-600 dark:text-cyber-muted">{t('newGame.selectFieldPrompt', 'בחר מגרש:')}</Text>
                        {fieldsLoading && <ActivityIndicator size="small" />}
                    </View>
                    {selectedField && (
                        <View testID="new-game-selected-field" className="flex-row items-center bg-brand-mist dark:bg-brand-ink border border-brand rounded-xl p-3 gap-3 mb-3">
                            <View className="flex-1 gap-0.5">
                                <Text className="text-xs text-gray-500 dark:text-cyber-muted">{t('newGame.selectedField', 'המגרש שנבחר')}</Text>
                                <Text className="text-base font-bold text-brand-dark dark:text-brand-light" numberOfLines={1}>{selectedField.name}</Text>
                                {!!selectedField.location && (
                                    <Text className="text-sm text-gray-500 dark:text-cyber-muted" numberOfLines={1}>{selectedField.location}</Text>
                                )}
                            </View>
                            <TouchableOpacity accessibilityRole="button" testID="new-game-change-field" onPress={openMapModal} className="px-4 min-h-[44px] items-center justify-center rounded-full bg-white dark:bg-cyber-card border border-brand-pale">
                                <Text className="text-brand-dark dark:text-brand-light font-bold text-xs">{t('newGame.changeField', 'שינוי')}</Text>
                            </TouchableOpacity>
                        </View>
                    )}
                    {/* key remounts the list on selection change: a fresh horizontal ScrollView opens at its logical start on iOS and Android RTL, and the selection is ordered first. */}
                    <ScrollView key={selectedField?.id ?? 'none'} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 4, gap: 12 }}>
                        {orderedFields.map((field, index) => (
                            <TouchableOpacity accessibilityRole="button"
                                key={field.id}
                                testID={`new-game-field-${index}`}
                                onPress={() => setSelectedField(field)}
                                className={`p-3 rounded-xl border w-40 ${selectedField?.id === field.id ? 'bg-brand-mist dark:bg-brand-ink border-brand' : 'bg-white dark:bg-cyber-card border-gray-200 dark:border-cyber-border'}`}
                            >
                                <Text className={`font-bold ${selectedField?.id === field.id ? 'text-brand-dark dark:text-brand-light' : 'text-gray-800 dark:text-cyber-text'}`} numberOfLines={1}>{field.name}</Text>
                                <Text className="text-sm text-gray-500 dark:text-cyber-muted" numberOfLines={1}>{field.location}</Text>
                            </TouchableOpacity>
                        ))}
                    </ScrollView>

                    {!fieldsLoading && orderedFields.length === 0 ? (
                        // No field matches this city: the same call to action the web picker shows.
                        // It only opens the add-field request; the game's own location is untouched.
                        <TouchableOpacity
                            testID="new-game-add-field-cta"
                            onPress={() => setShowSuggestField(true)}
                            accessibilityRole="button"
                            className="flex-row items-center border border-brand rounded-xl px-4 py-3 mt-1"
                            style={{ minHeight: 48, gap: 8 }}
                        >
                            <FontAwesome name="plus-circle" size={16} color="#059669" />
                            <Text className="flex-1 text-brand-dark dark:text-brand-light font-bold text-sm">
                                {t('field.addFieldCta', 'לא מצאת את המגרש שלך? הוסף אותו ונאשר בהקדם')}
                            </Text>
                        </TouchableOpacity>
                    ) : (
                        <TouchableOpacity
                            onPress={() => setShowSuggestField(true)}
                            accessibilityRole="button"
                            className="flex-row flex-wrap items-center mt-3"
                            style={{ minHeight: 44 }}
                        >
                            <Text className="text-gray-500 dark:text-cyber-muted text-xs">{t('newGame.suggestLink', 'לא מצאת את המגרש שלך?')} </Text>
                            <Text className="text-brand-dark dark:text-brand-light font-bold text-xs">{t('newGame.suggestAction', 'הוסף אותו ונאשר בהקדם')}</Text>
                        </TouchableOpacity>
                    )}
                </View>

                {/* Date & Time */}
                <View className="bg-white dark:bg-cyber-card p-4 rounded-xl mb-4 shadow-sm">
                    <Text className="text-lg font-bold mb-4 text-gray-800 dark:text-cyber-text">{t('newGame.when', 'מתי?')}</Text>
                    <View className="flex-row justify-between">
                        <TouchableOpacity accessibilityRole="button"
                            testID="new-game-date"
                            onPress={() => setShowDatePicker(true)}
                            className="flex-1 bg-gray-100 dark:bg-cyber-border p-3 rounded-lg mr-2 items-center"
                        >
                            <Text className="text-gray-500 dark:text-cyber-muted text-xs mb-1">{t('newGame.date', 'תאריך')}</Text>
                            <Text className="text-gray-800 dark:text-cyber-text font-medium">{formatDate(date, i18n.language)}</Text>
                        </TouchableOpacity>

                        <TouchableOpacity accessibilityRole="button"
                            testID="new-game-time"
                            onPress={() => setShowTimePicker(true)}
                            className="flex-1 bg-gray-100 dark:bg-cyber-border p-3 rounded-lg ml-2 items-center"
                        >
                            <Text className="text-gray-500 dark:text-cyber-muted text-xs mb-1">{t('newGame.time', 'שעה')}</Text>
                            <Text className="text-gray-800 dark:text-cyber-text font-medium">{formatTimeOfDay(time, i18n.language)}</Text>
                        </TouchableOpacity>
                    </View>

                    {showDatePicker && (
                        <DateTimePicker value={date} mode="date" display="default" onChange={(e, d) => { setShowDatePicker(false); if (d) setDate(d); }} minimumDate={new Date()} />
                    )}
                    {showTimePicker && (
                        <DateTimePicker value={time} mode="time" display="default" onChange={(e, d) => { setShowTimePicker(false); if (d) setTime(d); }} />
                    )}
                </View>

                {/* Config */}
                <View className="bg-white dark:bg-cyber-card p-4 rounded-xl mb-4 shadow-sm">
                    <Text className="text-lg font-bold mb-4 text-gray-800 dark:text-cyber-text">{t('game.details')}</Text>

                    <View className="flex-row items-center justify-between mb-4">
                        <Text className="text-gray-700 dark:text-cyber-text">{t('newGame.durationLabel', 'משך המשחק')}</Text>
                        <TouchableOpacity
                            testID="new-game-duration"
                            onPress={() => setShowDurationPicker(true)}
                            accessibilityRole="button"
                            accessibilityLabel={`${t('newGame.durationLabel', 'משך המשחק')}: ${formatDurationHM(duration)}`}
                            className="bg-gray-100 dark:bg-cyber-border px-2 rounded-lg w-20 min-h-[44px] items-center justify-center"
                        >
                            <Text className="text-gray-900 dark:text-cyber-text" style={{ fontVariant: ['tabular-nums'] }}>{formatDurationHM(duration)}</Text>
                        </TouchableOpacity>
                    </View>

                    <View className="flex-row items-center justify-between mb-4">
                        <Text className="text-gray-700 dark:text-cyber-text">{t('newGame.maxPlayers')}</Text>
                        <TextInput
                            value={maxPlayers}
                            onChangeText={onMaxPlayersChange}
                            keyboardType="number-pad"
                            className="bg-gray-100 dark:bg-cyber-border p-2 rounded-lg w-20 text-center text-gray-900 dark:text-cyber-text"
                        />
                    </View>

                    <View className="flex-row items-center justify-between mb-4">
                        <Text className="text-gray-700 dark:text-cyber-text">{t('newGame.teamSize', 'גודל קבוצה (אופציונלי)')}</Text>
                        <TextInput
                            value={teamSize}
                            onChangeText={onTeamSizeChange}
                            keyboardType="number-pad"
                            placeholder={t('newGame.teamSizePlaceholder', 'לדוגמה: 5')}
                            className="bg-gray-100 dark:bg-cyber-border p-2 rounded-lg w-20 text-center text-gray-900 dark:text-cyber-text"
                        />
                    </View>

                    <View className="flex-row items-center justify-between mb-4">
                        <Text className="text-gray-700 dark:text-cyber-text">{t('newGame.price')}</Text>
                        <TextInput
                            testID="new-game-price"
                            value={price}
                            // Whole shekels only: the API stores price as an integer.
                            onChangeText={onPriceChange}
                            keyboardType="number-pad"
                            className="bg-gray-100 dark:bg-cyber-border p-2 rounded-lg w-20 text-center text-gray-900 dark:text-cyber-text"
                        />
                    </View>

                    <View className="flex-row items-center justify-between mb-4">
                        <Text className="text-gray-700 dark:text-cyber-text font-bold">{t('newGame.privateGame', 'משחק פרטי (לחברים בלבד)')}</Text>
                        <Switch value={isPrivate} onValueChange={setIsPrivate} trackColor={{ true: '#059669' }} />
                    </View>

                    {isPrivate && (
                        <View className="mb-4">
                            <FriendsOnlyLinkPolicyPicker value={friendsOnlyLinkPolicy} onChange={setFriendsOnlyLinkPolicy} />
                        </View>
                    )}

                    <View className="flex-row items-center justify-between">
                        <Text className="text-gray-700 dark:text-cyber-text font-bold">{t('newGame.requiresApproval', 'דורש אישור הצטרפות')}</Text>
                        <Switch value={requiresApproval} onValueChange={setRequiresApproval} trackColor={{ true: '#059669' }} />
                    </View>
                </View>

                {/* Optional Description */}
                <View className="bg-white dark:bg-cyber-card p-4 rounded-xl mb-4 shadow-sm">
                    <Text className="text-lg font-bold mb-2 text-gray-800 dark:text-cyber-text">{t('newGame.additionalInfo', 'מידע נוסף')}</Text>
                    <TextInput
                        value={description}
                        onChangeText={setDescription}
                        placeholder={t('newGame.specialInstructions', 'הוראות מיוחדות?')}
                        multiline
                        className="bg-gray-100 dark:bg-cyber-border p-3 rounded-lg h-24 text-top text-gray-900 dark:text-cyber-text"
                    />
                </View>

                {/* Auto Welcome Message */}
                <View className="bg-white dark:bg-cyber-card p-4 rounded-xl mb-4 shadow-sm">
                    <Text className="text-lg font-bold mb-2 text-gray-800 dark:text-cyber-text">{t('newGame.autoWelcomeMessage', 'הודעת פתיחה אוטומטית (נשלח בפרטי למצטרפים)')}</Text>
                    <TextInput
                        value={welcomeMessage}
                        onChangeText={setWelcomeMessage}
                        placeholder={t('newGame.autoWelcomePlaceholder', 'לדוגמה: אהלן! לשלם בביט למספר 054-1234567')}
                        multiline
                        className="bg-gray-100 dark:bg-cyber-border p-3 rounded-lg h-24 text-top text-gray-900 dark:text-cyber-text"
                    />
                </View>

                {/* צרף חברים */}
                <View className="bg-white dark:bg-cyber-card p-4 rounded-xl mb-4 shadow-sm">
                    <Text className="text-lg font-bold mb-2 text-gray-800 dark:text-cyber-text">{t('newGame.addFriends', 'צרף חברים למשחק')}</Text>
                    <TextInput
                        value={searchFriendQuery}
                        onChangeText={setSearchFriendQuery}
                        placeholder={t('newGame.searchFriendsPlaceholder', 'חפש חברים...')}
                        className="bg-gray-100 dark:bg-cyber-border p-2 rounded-lg text-right mb-3 text-sm text-gray-900 dark:text-cyber-text"
                    />
                    
                    {friends.length === 0 ? (
                        <Text className="text-gray-400 dark:text-cyber-muted text-xs text-center my-2">{t('friends.noFriends', 'אין חברים ברשימה')}</Text>
                    ) : (
                        <ScrollView horizontal showsHorizontalScrollIndicator={false} className="flex-row" contentContainerStyle={{ paddingHorizontal: 4 }}>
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
                </View>

                {/* Advanced Options */}
                <View className="bg-white dark:bg-cyber-card p-4 rounded-xl mb-6 shadow-sm">
                    <TouchableOpacity accessibilityRole="button" onPress={() => setShowAdvanced(!showAdvanced)} className="flex-row justify-between items-center py-2">
                        <Text className="text-lg font-bold text-gray-800 dark:text-cyber-text">{t('newGame.advancedOptions', 'אפשרויות מתקדמות')}</Text>
                        <FontAwesome name={showAdvanced ? "chevron-up" : "chevron-down"} size={16} color="#4b5563" />
                    </TouchableOpacity>

                    {showAdvanced && (
                        <View className="mt-4">
                            
                            {/* הרשמה עתידית */}
                            <View className="mb-6 p-4 bg-gray-50 dark:bg-cyber-bg rounded-lg border border-gray-100 dark:border-cyber-border">
                                <View className="flex-row items-center justify-between mb-4">
                                    <Text className="text-gray-800 dark:text-cyber-text font-bold text-sm">{t('newGame.futureRegistration', 'הרשמה עתידית')}</Text>
                                    <Switch value={futureRegistration} onValueChange={setFutureRegistration} trackColor={{ true: '#059669' }} />
                                </View>
                                {futureRegistration && (
                                    <View className="flex-row justify-between">
                                        <TouchableOpacity accessibilityRole="button" onPress={() => setActivePicker('futureRegDate')} className="flex-1 bg-white dark:bg-cyber-card p-2 rounded-lg mr-2 border border-gray-200 dark:border-cyber-border">
                                            <Text className="text-center text-gray-900 dark:text-cyber-text">{formatDate(futureRegDate, i18n.language)}</Text>
                                        </TouchableOpacity>
                                        <TouchableOpacity accessibilityRole="button" onPress={() => setActivePicker('futureRegTime')} className="flex-1 bg-white dark:bg-cyber-card p-2 rounded-lg border border-gray-200 dark:border-cyber-border">
                                            <Text className="text-center text-gray-900 dark:text-cyber-text">{formatTimeOfDay(futureRegTime, i18n.language)}</Text>
                                        </TouchableOpacity>
                                    </View>
                                )}
                            </View>

                            {/* Lottery */}
                            <View className="mb-6 p-4 bg-orange-50 rounded-lg border border-orange-100">
                                <View className="flex-row items-center justify-between mb-4">
                                    <Text className="text-orange-900 font-bold text-sm">{t('newGame.lotterySystem', 'מערכת הגרלה')}</Text>
                                    <Switch value={lotteryEnabled} onValueChange={setLotteryEnabled} trackColor={{ true: '#f97316' }} />
                                </View>
                                {lotteryEnabled && (
                                    <>
                                        <View className="flex-row justify-between mb-4">
                                            <TouchableOpacity accessibilityRole="button" onPress={() => setActivePicker('lotteryDate')} className="flex-1 bg-white dark:bg-cyber-card p-2 rounded-lg mr-2 border border-orange-200">
                                                <Text className="text-center text-gray-900 dark:text-cyber-text">{formatDate(lotteryDate, i18n.language)}</Text>
                                            </TouchableOpacity>
                                            <TouchableOpacity accessibilityRole="button" onPress={() => setActivePicker('lotteryTime')} className="flex-1 bg-white dark:bg-cyber-card p-2 rounded-lg border border-orange-200">
                                                <Text className="text-center text-gray-900 dark:text-cyber-text">{formatTimeOfDay(lotteryTime, i18n.language)}</Text>
                                            </TouchableOpacity>
                                        </View>
                                        <View className="flex-row items-center justify-between">
                                            <Text className="text-orange-900 text-xs">{t('editGame.organizerInLottery', 'כלול מארגן בהגרלה')}</Text>
                                            <Switch value={organizerInLottery} onValueChange={setOrganizerInLottery} trackColor={{ true: '#f97316' }} />
                                        </View>
                                    </>
                                )}
                            </View>

                            {/* פתח לציבור בהמשך (Only if Private) */}
                            {isPrivate && (
                                <View className="mb-2 p-4 bg-green-50 dark:bg-brand-ink rounded-lg border border-green-100">
                                    <View className="flex-row items-center justify-between mb-4">
                                        <Text className="text-green-900 font-bold text-sm">{t('editGame.makePublicLater', 'פתח לציבור בהמשך')}</Text>
                                        <Switch value={makePublicLater} onValueChange={setMakePublicLater} trackColor={{ true: '#22c55e' }} />
                                    </View>
                                    {makePublicLater && (
                                        <View className="flex-row justify-between">
                                            <TouchableOpacity accessibilityRole="button" onPress={() => setActivePicker('publicDate')} className="flex-1 bg-white dark:bg-cyber-card p-2 rounded-lg mr-2 border border-green-200">
                                                <Text className="text-center text-gray-900 dark:text-cyber-text">{formatDate(publicDate, i18n.language)}</Text>
                                            </TouchableOpacity>
                                            <TouchableOpacity accessibilityRole="button" onPress={() => setActivePicker('publicTime')} className="flex-1 bg-white dark:bg-cyber-card p-2 rounded-lg border border-green-200">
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

                <TouchableOpacity accessibilityRole="button"
                    testID="new-game-submit"
                    onPress={handleSubmit}
                    disabled={submitting}
                    className={`p-4 rounded-xl items-center mb-10 ${submitting ? 'bg-brand-soft' : 'bg-brand'}`}
                >
                    <Text className="text-white font-bold text-lg">
                        {submitting ? t('newGame.creating', 'יוצר...') : t('newGame.createGame', 'צור משחק')}
                    </Text>
                </TouchableOpacity>

            </ScrollView>

            <Modal visible={showMapModal} animationType="slide" onRequestClose={closeMapModal} onDismiss={finishMapDismiss}>
                <View className="flex-1 bg-white dark:bg-cyber-card">
                    <View className="flex-row justify-between items-center px-4 pb-3 border-b border-gray-200 dark:border-cyber-border" style={{ paddingTop: insets.top + 12 }}>
                        <Text className="text-lg font-bold text-gray-900 dark:text-cyber-text">{t('newGame.selectLocationModalTitle', 'בחר מיקום')}</Text>
                        <TouchableOpacity accessibilityRole="button" onPress={closeMapModal} className="min-h-[44px] min-w-[44px] items-end justify-center" hitSlop={8}>
                            <Text className="text-brand dark:text-brand-light font-bold text-base">{t('newGame.close', 'סגור')}</Text>
                        </TouchableOpacity>
                    </View>

                    <View className="px-3 pt-3 pb-2">
                        <View className="flex-row items-center bg-gray-100 dark:bg-cyber-border rounded-xl px-3">
                            <FontAwesome name="search" size={14} color="#6b7280" />
                            <TextInput
                                value={addressQuery}
                                onChangeText={(v) => {
                                    setAddressQuery(v);
                                    setAddressNotFound(false);
                                }}
                                onSubmitEditing={searchAddressOnMap}
                                returnKeyType="search"
                                placeholder={t('newGame.searchAddress', 'חפש כתובת…')}
                                className="flex-1 p-3 text-gray-900 dark:text-cyber-text"
                            />
                            {addressSearching ? (
                                <ActivityIndicator size="small" />
                            ) : addressQuery.trim().length >= 2 ? (
                                <TouchableOpacity accessibilityRole="button" onPress={searchAddressOnMap} className="py-3 ps-2">
                                    <Text className="text-brand-dark dark:text-brand-light font-bold">{t('newGame.searchAddressGo', 'חפש')}</Text>
                                </TouchableOpacity>
                            ) : null}
                        </View>
                        {addressNotFound && (
                            <Text className="text-red-500 text-xs mt-1">{t('newGame.addressNotFound', 'לא נמצאה כתובת')}</Text>
                        )}
                    </View>

                    <AppBaseMap
                        ref={mapRef}
                        variant="fill"
                        className="flex-1 mx-2 mb-2 rounded-3xl overflow-hidden shadow-sm border border-gray-200 dark:border-cyber-border relative"
                        markers={gameMapMarkers}
                        renderMarker={renderGameFieldMarker}
                        selectedMarkerId={mapSelectedField?.id || null}
                        onMapPress={handleMapPress}
                        onBoundsChange={handleMapBoundsChange}
                        boundsDebounceMs={300}
                        loading={mapLoading}
                        initialRegion={mapInitialRegion}
                        overlayChildren={customPoint ? <CustomPointMarker coordinate={customPoint} /> : null}
                        bottomSheet={mapBottomSheet}
                        showSportFilter
                    />
                </View>
            </Modal>

            <DurationPickerModal
                visible={showDurationPicker}
                valueHours={duration}
                onSelect={setDuration}
                onClose={() => setShowDurationPicker(false)}
            />

            <SuggestFieldModal
                visible={showSuggestField}
                onClose={() => setShowSuggestField(false)}
            />
        </>
    );
}
