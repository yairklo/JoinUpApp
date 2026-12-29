import { View, ScrollView, TouchableOpacity, TextInput, I18nManager } from 'react-native';
import Text from '@/components/ui/ThemedText';
import { usePalette } from '@/theme/palette';
import MapView, { Marker } from 'react-native-maps';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useLocalSearchParams, Stack } from 'expo-router';
import { useAuth, useUser } from '@clerk/clerk-expo';
import { useMyName } from '@/hooks/useMyAvatar';
import { useTranslation } from 'react-i18next';
import { gamesApi } from '@/services/api';
import LoadingMotif from '@/components/loading/LoadingMotif';
import { SocketManager } from '@/services/socketManager';
import FontAwesome from '@expo/vector-icons/FontAwesome';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useChatLogic } from '@/hooks/useChatLogic';
import DateTimePicker from '@react-native-community/datetimepicker';
import { useAuthTokenRef, useSignedOutSinceMount } from '@/hooks/useAuthTokenRef';
import { appAlert } from '@/i18n/appAlert';
import { formatDate, formatTimeOfDay } from '@/utils/dateLocale';

type PickState = {
  gameId: string;
  organizerId: string;
  pickDrawAt: string | null;
  pickingStartsAt: string | null;
  pickDrawExecutedAt: string | null;
  pickSessionStatus: string;
  pickTurnOrder: string[];
  pickOrderType: string;
  currentTurnManagerId: string | null;
  managers: { id: string; name?: string | null; avatar?: string | null; role?: string }[];
  teams: {
    id: string;
    name: string;
    color: string;
    managerId?: string | null;
    players: { id: string; name?: string | null }[];
  }[];
  bench: { id: string; name?: string | null }[];
  managerPickChatId: string | null;
  game?: { fieldName?: string | null; fieldLat?: number | null; fieldLng?: number | null; managers?: { id: string; role?: string }[] } | null;
  pendingTrades: {
    id: string;
    proposerId: string;
    receiverId: string;
    offeredPlayerIds: string[];
    requestedPlayerIds: string[];
  }[];
};

function toLocalInput(iso: string | null) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function pickStatusLabel(status: string, t: (key: string) => string) {
  const map: Record<string, string> = {
    IDLE: t('teams.statusIdle'),
    DRAW_SCHEDULED: t('teams.statusDrawScheduled'),
    ORDER_SET: t('teams.statusOrderSet'),
    PICKING: t('teams.statusPicking'),
    COMPLETED: t('teams.statusCompleted'),
  };
  return map[status] || status;
}

export default function LiveTeamManagementScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { getToken } = useAuth();
  const getTokenRef = useAuthTokenRef();
  const signedOutSinceMount = useSignedOutSinceMount();
  const { user } = useUser();
  const router = useRouter();
  const { t, i18n } = useTranslation();
  const P = usePalette();

  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<PickState | null>(null);
  const [presence, setPresence] = useState<Record<string, boolean>>({});
  
  const [drawDate, setDrawDate] = useState<Date | null>(null);
  const [pickDate, setPickDate] = useState<Date | null>(null);
  const [activePicker, setActivePicker] = useState<'drawDate'|'drawTime'|'pickDate'|'pickTime'|null>(null);
  const [pickOrderTypeLocal, setPickOrderTypeLocal] = useState<'CIRCULAR'|'SNAKE'>('CIRCULAR');
  
  const loadedRef = React.useRef(false);
  
  const [waitingOffline, setWaitingOffline] = useState(false);
  const [tradeReceiverId, setTradeReceiverId] = useState<string | null>(null);
  const [offeredId, setOfferedId] = useState<string | null>(null);
  const [requestedId, setRequestedId] = useState<string | null>(null);

  const userId = user?.id || '';
  const isOrganizer = state?.organizerId === userId;
  // Roles live on the embedded game (state.managers carries no role); the server only allows MANAGER+ to save teams.
  const isManager = (state?.game?.managers || []).some((m) => m.id === userId && m.role === 'MANAGER');
  const myTurn = state?.currentTurnManagerId === userId;
  const currentOnline = state?.currentTurnManagerId ? !!presence[state.currentTurnManagerId] : false;
  const pickingActive = state?.pickSessionStatus === 'PICKING';
  const showOfflineControls =
    !!pickingActive &&
    !!isOrganizer &&
    !!state?.currentTurnManagerId &&
    state.currentTurnManagerId !== userId &&
    !currentOnline;

  const load = useCallback(async () => {
    try {
      const token = await getTokenRef.current();
      if (!token) return;
      const data = await gamesApi.getPickSession(id, token);
      setState(data);
      if (!loadedRef.current) {
        setDrawDate(data.pickDrawAt ? new Date(data.pickDrawAt) : null);
        setPickDate(data.pickingStartsAt ? new Date(data.pickingStartsAt) : null);
        setPickOrderTypeLocal(data.pickOrderType === 'SNAKE' ? 'SNAKE' : 'CIRCULAR');
        loadedRef.current = true;
      }
    } catch (e) {
      if (signedOutSinceMount()) return;
      console.error(e);
      appAlert(t('teams.error'), t('teams.loadFailed'));
      router.back();
    } finally {
      setLoading(false);
    }
  }, [getTokenRef, id, router, t]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!id) return;
    SocketManager.emit('joinPickSession', id);

    const unsubState = SocketManager.on('pick:state', (payload: PickState) => {
      if (payload?.gameId === id) setState(payload);
    });
    const unsubPresence = SocketManager.on(
      'pick:presence',
      (payload: { userId: string; isOnline: boolean; gameId?: string }) => {
        if (payload.gameId && payload.gameId !== id) return;
        setPresence((prev) => ({ ...prev, [payload.userId]: payload.isOnline }));
      }
    );
    const unsubClassic = SocketManager.on(
      'presence:update',
      (payload: { userId: string; isOnline: boolean }) => {
        setPresence((prev) => ({ ...prev, [payload.userId]: payload.isOnline }));
      }
    );
    const unsubTrade = SocketManager.on('trade:proposed', () => load());
    const unsubResolved = SocketManager.on('trade:resolved', () => load());

    return () => {
      SocketManager.emit('leavePickSession', id);
      unsubState();
      unsubPresence();
      unsubClassic();
      unsubTrade();
      unsubResolved();
    };
  }, [id, load]);

  useEffect(() => {
    for (const m of state?.managers || []) {
      SocketManager.emit('subscribePresence', m.id);
    }
  }, [state?.managers]);

  const managerName = useMemo(() => {
    const map: Record<string, string> = {};
    for (const m of state?.managers || []) map[m.id] = m.name || m.id;
    return map;
  }, [state?.managers]);

  const myTeam = state?.teams.find((t) => t.managerId === userId);
  const receiverTeam = state?.teams.find((t) => t.managerId === tradeReceiverId);

  const managerIdSet = useMemo(() => {
    const ids = new Set((state?.managers || []).map((m) => m.id));
    if (state?.organizerId) ids.add(state.organizerId);
    return ids;
  }, [state?.managers, state?.organizerId]);

  const pickableBench = useMemo(
    () => (state?.bench || []).filter((p) => !managerIdSet.has(p.id)),
    [state?.bench, managerIdSet]
  );

  const tradableMyPlayers = useMemo(
    () => (myTeam?.players || []).filter((p) => !managerIdSet.has(p.id)),
    [myTeam?.players, managerIdSet]
  );

  const tradableReceiverPlayers = useMemo(
    () => (receiverTeam?.players || []).filter((p) => !managerIdSet.has(p.id)),
    [receiverTeam?.players, managerIdSet]
  );

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
    } catch (e: any) {
      appAlert(t('teams.error'), e?.message || t('teams.failed'));
    } finally {
      setBusy(false);
    }
  };

  const saveSchedule = () =>
    run(async () => {
      const token = await getToken();
      if (!token) return;
      const data = await gamesApi.updatePickSchedule(
        id,
        {
          pickDrawAt: drawDate ? drawDate.toISOString() : null,
          pickingStartsAt: pickDate ? pickDate.toISOString() : null,
          pickOrderType: pickOrderTypeLocal,
        },
        token
      );
      setState(data);
      appAlert(t('teams.success'), t('teams.scheduleSaved'));
    });

  const handleDateChange = (event: any, selectedDate?: Date) => {
    if (!selectedDate) {
      setActivePicker(null);
      return;
    }
    
    if (activePicker === 'drawDate' || activePicker === 'drawTime') {
      const newDate = drawDate ? new Date(drawDate) : new Date();
      if (activePicker === 'drawDate') {
        newDate.setFullYear(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate());
      } else {
        newDate.setHours(selectedDate.getHours(), selectedDate.getMinutes());
      }
      setDrawDate(newDate);
    } else if (activePicker === 'pickDate' || activePicker === 'pickTime') {
      const newDate = pickDate ? new Date(pickDate) : new Date();
      if (activePicker === 'pickDate') {
        newDate.setFullYear(selectedDate.getFullYear(), selectedDate.getMonth(), selectedDate.getDate());
      } else {
        newDate.setHours(selectedDate.getHours(), selectedDate.getMinutes());
      }
      setPickDate(newDate);
    }
    setActivePicker(null);
  };

  const assignCaptain = (userId: string) =>
    run(async () => {
      if (!isOrganizer || !userId) return;
      const token = await getToken();
      if (!token) return;
      await gamesApi.setCaptain(id, userId, true, token);
      await load();
    });

  const removeCaptain = (userId: string) =>
    run(async () => {
      if (!isOrganizer || !userId) return;
      const token = await getToken();
      if (!token) return;
      await gamesApi.setCaptain(id, userId, false, token);
      await load();
    });

  const moveOrder = (index: number, dir: -1 | 1) =>
    run(async () => {
      if (!state || !isOrganizer) return;
      const order = [...state.pickTurnOrder];
      const j = index + dir;
      if (j < 0 || j >= order.length) return;
      [order[index], order[j]] = [order[j], order[index]];
      const token = await getToken();
      if (!token) return;
      const data = await gamesApi.reorderPickOrder(id, order, token);
      setState(data);
    });

  const pickPlayer = (playerId: string, onBehalf?: boolean) =>
    run(async () => {
      const token = await getToken();
      if (!token) return;
      const data = await gamesApi.makePick(
        id,
        {
          playerId,
          ...(onBehalf && state?.currentTurnManagerId
            ? { onBehalfOfManagerId: state.currentTurnManagerId }
            : {}),
        },
        token
      );
      setState(data);
      setWaitingOffline(false);
    });

  const submitTrade = () =>
    run(async () => {
      if (!tradeReceiverId || !offeredId || !requestedId) {
        throw new Error(t('teams.selectTradePartners'));
      }
      const token = await getToken();
      if (!token) return;
      const result = await gamesApi.proposeTrade(
        id,
        {
          receiverId: tradeReceiverId,
          offeredPlayerIds: [offeredId],
          requestedPlayerIds: [requestedId],
        },
        token
      );
      if (result?.state) setState(result.state);
      else await load();
    });

  const resolve = (tradeId: string, approve: boolean) =>
    run(async () => {
      const token = await getToken();
      if (!token) return;
      const data = await gamesApi.resolveTrade(id, tradeId, approve, token);
      setState(data);
    });

  if (loading || !state) {
    return (
      <SafeAreaView style={{ flex: 1, justifyContent: 'center', alignItems: 'center' }}>
        <Stack.Screen options={{ title: t('teams.live'), headerShown: true }} />
        <LoadingMotif id="passing-lane" label={t('teams.loadingTeamsSelection', 'טוען בחירת קבוצות…')} />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: P.surface }}>
      <Stack.Screen options={{ title: t('teams.live'), headerShown: true }} />
      <ScrollView contentContainerStyle={{ padding: 16, gap: 16 }}>
        {typeof state.game?.fieldLat === 'number' && typeof state.game?.fieldLng === 'number' && (
          <View style={{ height: 160, borderRadius: 12, overflow: 'hidden' }}>
            <MapView
              style={{ flex: 1 }}
              initialRegion={{
                latitude: state.game.fieldLat,
                longitude: state.game.fieldLng,
                latitudeDelta: 0.01,
                longitudeDelta: 0.01,
              }}
              scrollEnabled={false}
              zoomEnabled={false}
            >
              <Marker
                coordinate={{ latitude: state.game.fieldLat, longitude: state.game.fieldLng }}
                title={state.game.fieldName || undefined}
              />
            </MapView>
          </View>
        )}

        {(isOrganizer || isManager) && (
          <TouchableOpacity accessibilityRole="button"
            onPress={() => router.push(`/game/teams/quick/${id}`)}
            style={{ borderWidth: 1, borderColor: P.cardBorder, borderRadius: 16, padding: 12, flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: P.surface }}
          >
            <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: P.brandBg, alignItems: 'center', justifyContent: 'center' }}>
              <FontAwesome name="users" size={18} color="#059669" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={{ fontWeight: '800', fontSize: 16, color: P.text }}>{t('teams.quickEdit')}</Text>
              <Text style={{ color: P.muted, fontSize: 12 }}>{t('teams.quickEditOpen')}</Text>
            </View>
            <FontAwesome name={I18nManager.isRTL ? 'angle-left' : 'angle-right'} size={20} color="#9ca3af" />
          </TouchableOpacity>
        )}

        {isOrganizer && (
          <View style={{ borderWidth: 1, borderColor: P.cardBorder, borderRadius: 12, padding: 12, gap: 8 }}>
            <Text style={{ fontWeight: '700', fontSize: 16 }}>{t('teams.scheduleTitle')}</Text>
            <Text style={{ color: P.muted, fontSize: 12 }}>{t('teams.scheduleHint')}</Text>
            <Text style={{ fontSize: 12, fontWeight: '600' }}>{t('teams.drawTime')}</Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TouchableOpacity accessibilityRole="button"
                onPress={() => setActivePicker('drawDate')}
                style={{ flex: 1, borderWidth: 1, borderColor: P.inputBorder, borderRadius: 8, padding: 10, backgroundColor: P.inputBg }}
              >
                <Text style={{ textAlign: 'center' }}>{drawDate ? formatDate(drawDate, i18n.language) : t('teams.selectDate', 'בחר תאריך')}</Text>
              </TouchableOpacity>
              <TouchableOpacity accessibilityRole="button"
                onPress={() => setActivePicker('drawTime')}
                style={{ flex: 1, borderWidth: 1, borderColor: P.inputBorder, borderRadius: 8, padding: 10, backgroundColor: P.inputBg }}
              >
                <Text style={{ textAlign: 'center' }}>{drawDate ? formatTimeOfDay(drawDate, i18n.language) : t('teams.selectTime', 'בחר שעה')}</Text>
              </TouchableOpacity>
            </View>

            <Text style={{ fontSize: 12, fontWeight: '600' }}>{t('teams.pickingStartTime')}</Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TouchableOpacity accessibilityRole="button"
                onPress={() => setActivePicker('pickDate')}
                style={{ flex: 1, borderWidth: 1, borderColor: P.inputBorder, borderRadius: 8, padding: 10, backgroundColor: P.inputBg }}
              >
                <Text style={{ textAlign: 'center' }}>{pickDate ? formatDate(pickDate, i18n.language) : t('teams.selectDate', 'בחר תאריך')}</Text>
              </TouchableOpacity>
              <TouchableOpacity accessibilityRole="button"
                onPress={() => setActivePicker('pickTime')}
                style={{ flex: 1, borderWidth: 1, borderColor: P.inputBorder, borderRadius: 8, padding: 10, backgroundColor: P.inputBg }}
              >
                <Text style={{ textAlign: 'center' }}>{pickDate ? formatTimeOfDay(pickDate, i18n.language) : t('teams.selectTime', 'בחר שעה')}</Text>
              </TouchableOpacity>
            </View>
            <Text style={{ fontSize: 12, fontWeight: '600' }}>{t('teams.pickOrder', 'סדר בחירה')}</Text>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <TouchableOpacity accessibilityRole="button"
                onPress={() => setPickOrderTypeLocal('CIRCULAR')}
                style={{ flex: 1, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: pickOrderTypeLocal === 'CIRCULAR' ? '#2563eb' : '#d1d5db', backgroundColor: pickOrderTypeLocal === 'CIRCULAR' ? P.infoBg : 'transparent', alignItems: 'center' }}
              >
                <Text style={{ color: pickOrderTypeLocal === 'CIRCULAR' ? '#2563eb' : P.text2, fontWeight: '600' }}>{t('teams.orderCircular', 'מעגלי')}</Text>
              </TouchableOpacity>
              <TouchableOpacity accessibilityRole="button"
                onPress={() => setPickOrderTypeLocal('SNAKE')}
                style={{ flex: 1, padding: 10, borderRadius: 8, borderWidth: 1, borderColor: pickOrderTypeLocal === 'SNAKE' ? '#2563eb' : '#d1d5db', backgroundColor: pickOrderTypeLocal === 'SNAKE' ? P.infoBg : 'transparent', alignItems: 'center' }}
              >
                <Text style={{ color: pickOrderTypeLocal === 'SNAKE' ? '#2563eb' : P.text2, fontWeight: '600' }}>{t('teams.orderSnake', 'נחש')}</Text>
              </TouchableOpacity>
            </View>
            <TouchableOpacity accessibilityRole="button"
              onPress={saveSchedule}
              disabled={busy}
              style={{ backgroundColor: '#2563eb', padding: 12, borderRadius: 8, alignItems: 'center' }}
            >
              <Text style={{ color: '#fff', fontWeight: '700' }}>{t('teams.saveSchedule')}</Text>
            </TouchableOpacity>

            {activePicker && (
              <DateTimePicker
                value={
                  (activePicker.startsWith('draw') ? drawDate : pickDate) || new Date()
                }
                mode={activePicker.endsWith('Date') ? 'date' : 'time'}
                display="default"
                onChange={handleDateChange}
              />
            )}
          </View>
        )}

        <View style={{ borderWidth: 1, borderColor: P.cardBorder, borderRadius: 12, padding: 12 }}>
          <Text style={{ fontWeight: '700', fontSize: 16, marginBottom: 8 }}>{t('teams.captainsTitle', 'קפטנים (בוחרים שחקנים)')}</Text>
          {(state.managers.filter(m => m.id !== state.organizerId)).map(m => (
            <View key={m.id} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 4 }}>
              <Text style={{ fontWeight: '500' }}>{m.name || m.id}</Text>
              {isOrganizer && (
                <TouchableOpacity accessibilityRole="button" onPress={() => removeCaptain(m.id)} disabled={busy} style={{ padding: 4 }}>
                  <Text style={{ color: '#ef4444', fontSize: 12, fontWeight: '600' }}>{t('teams.remove', 'הסר')}</Text>
                </TouchableOpacity>
              )}
            </View>
          ))}
          {(state.managers.length <= 1) && (
            <Text style={{ color: P.muted, fontSize: 12 }}>{t('teams.noCaptainsSelected', 'לא נבחרו קפטנים')}</Text>
          )}

          {isOrganizer && (
            <View style={{ marginTop: 12 }}>
              <Text style={{ fontSize: 12, fontWeight: '600', marginBottom: 4 }}>{t('teams.selectPlayerForCaptain', 'בחר שחקן לתפקיד קפטן:')}</Text>
              <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexDirection: 'row' }}>
                {[...state.bench, ...state.teams.flatMap(t => t.players)].map(p => (
                  <TouchableOpacity accessibilityRole="button"
                    key={p.id}
                    onPress={() => assignCaptain(p.id)}
                    disabled={busy}
                    style={{ backgroundColor: P.chipBg, paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, marginRight: 8 }}
                  >
                    <Text style={{ fontSize: 12 }}>{p.name || p.id}</Text>
                  </TouchableOpacity>
                ))}
              </ScrollView>
            </View>
          )}
        </View>

        <View style={{ borderWidth: 1, borderColor: P.cardBorder, borderRadius: 12, padding: 12 }}>
          <Text style={{ fontWeight: '700', fontSize: 16, marginBottom: 8 }}>
            {t('teams.status', { status: pickStatusLabel(state.pickSessionStatus, t) })}
          </Text>
          {(state.pickTurnOrder.length ? state.pickTurnOrder : state.managers.map((m) => m.id)).map(
            (mid, idx) => {
              const online = !!presence[mid];
              const isCurrent = state.currentTurnManagerId === mid;
              return (
                <View
                  key={mid}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 8,
                    paddingVertical: 8,
                    backgroundColor: isCurrent ? P.infoBg : 'transparent',
                    borderRadius: 8,
                    paddingHorizontal: 4,
                  }}
                >
                  <FontAwesome name="circle" size={10} color={online ? '#22c55e' : '#9ca3af'} />
                  <View style={{ flex: 1 }}>
                    <Text style={{ fontWeight: isCurrent ? '800' : '500' }}>
                      {idx + 1}. {managerName[mid]}
                      {isCurrent ? t('teams.currentTurn') : ''}
                    </Text>
                    <Text style={{ color: P.muted, fontSize: 12 }}>
                      {online ? t('teams.online') : t('teams.offline')}
                    </Text>
                  </View>
                  {isOrganizer && !!state.pickDrawExecutedAt && (
                    <View style={{ flexDirection: 'row', gap: 8 }}>
                      <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('a11y.moveUp', 'הזזה למעלה: {{name}}', { name: managerName[mid] })} onPress={() => moveOrder(idx, -1)} disabled={busy || idx === 0}>
                        <FontAwesome name="arrow-up" size={16} color={P.text2} />
                      </TouchableOpacity>
                      <TouchableOpacity accessibilityRole="button" accessibilityLabel={t('a11y.moveDown', 'הזזה למטה: {{name}}', { name: managerName[mid] })}
                        onPress={() => moveOrder(idx, 1)}
                        disabled={busy || idx === state.pickTurnOrder.length - 1}
                      >
                        <FontAwesome name="arrow-down" size={16} color={P.text2} />
                      </TouchableOpacity>
                    </View>
                  )}
                </View>
              );
            }
          )}

          {showOfflineControls && (
            <View style={{ marginTop: 10, padding: 10, backgroundColor: P.warnBg, borderRadius: 8 }}>
              <Text style={{ fontWeight: '600', marginBottom: 6 }}>{t('teams.managerOffline')}</Text>
              <View style={{ flexDirection: 'row', gap: 8 }}>
                <TouchableOpacity accessibilityRole="button"
                  onPress={() => setWaitingOffline(false)}
                  style={{ backgroundColor: '#ea580c', padding: 8, borderRadius: 6 }}
                >
                  <Text style={{ color: '#fff' }}>{t('teams.pickForThem')}</Text>
                </TouchableOpacity>
                <TouchableOpacity accessibilityRole="button"
                  onPress={() => setWaitingOffline(true)}
                  style={{ borderWidth: 1, borderColor: '#ea580c', padding: 8, borderRadius: 6 }}
                >
                  <Text style={{ color: '#ea580c' }}>{t('teams.wait')}</Text>
                </TouchableOpacity>
              </View>
              <Text style={{ marginTop: 6, fontSize: 12, color: P.warnText }}>
                {waitingOffline ? t('teams.noSkipWaiting') : t('teams.noSkipSelectBench')}
              </Text>
            </View>
          )}
        </View>

        <View style={{ borderWidth: 1, borderColor: P.cardBorder, borderRadius: 12, padding: 12 }}>
          <Text style={{ fontWeight: '700', fontSize: 16, marginBottom: 8 }}>
            {t('teams.bench', { count: pickableBench.length })}
          </Text>
          {pickableBench.map((p) => {
            const canPick =
              pickingActive &&
              ((myTurn && !showOfflineControls) || (showOfflineControls && !waitingOffline));
            return (
              <TouchableOpacity accessibilityRole="button"
                key={p.id}
                disabled={busy || !canPick}
                onPress={() => pickPlayer(p.id, !!(showOfflineControls && !waitingOffline))}
                style={{
                  padding: 12,
                  borderRadius: 8,
                  backgroundColor: canPick ? P.okBg : P.inputBg,
                  marginBottom: 6,
                  opacity: canPick ? 1 : 0.6,
                }}
              >
                <Text>{p.name || p.id}</Text>
              </TouchableOpacity>
            );
          })}
          {pickableBench.length === 0 && (
            <Text style={{ color: P.muted }}>{t('teams.noUnassigned')}</Text>
          )}
        </View>

        <View style={{ borderWidth: 1, borderColor: P.cardBorder, borderRadius: 12, padding: 12, gap: 10 }}>
          <Text style={{ fontWeight: '700', fontSize: 16 }}>{t('teams.teamsLive')}</Text>
          {state.teams.map((team) => (
            <View key={team.id} style={{ borderLeftWidth: 4, borderLeftColor: team.color, paddingLeft: 10 }}>
              <Text style={{ fontWeight: '700' }}>
                {team.name}
                {team.managerId ? ` · ${managerName[team.managerId] || ''}` : ''}
              </Text>
              <Text style={{ color: P.muted2, marginTop: 4 }}>
                {(team.players || []).map((p) => p.name || p.id).join(', ') || t('teams.noPicksYet')}
              </Text>
            </View>
          ))}
        </View>

        <View style={{ borderWidth: 1, borderColor: P.cardBorder, borderRadius: 12, padding: 12, gap: 8 }}>
          <Text style={{ fontWeight: '700', fontSize: 16 }}>{t('teams.playerSwaps')}</Text>
          <Text style={{ color: P.muted, fontSize: 12 }}>{t('teams.swapsHint')}</Text>
          <Text style={{ fontWeight: '600' }}>{t('teams.tradeWith')}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {(state.managers || [])
              .filter((m) => m.id !== userId)
              .map((m) => (
                <TouchableOpacity accessibilityRole="button"
                  key={m.id}
                  onPress={() => setTradeReceiverId(m.id)}
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderRadius: 16,
                    backgroundColor: tradeReceiverId === m.id ? '#2563eb' : P.neutralBg,
                  }}
                >
                  <Text style={{ color: tradeReceiverId === m.id ? '#fff' : P.text }}>{m.name || m.id}</Text>
                </TouchableOpacity>
              ))}
          </View>
          <Text style={{ fontWeight: '600' }}>{t('teams.youOffer')}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {tradableMyPlayers.map((p) => (
              <TouchableOpacity accessibilityRole="button"
                key={p.id}
                onPress={() => setOfferedId(p.id)}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: 16,
                  backgroundColor: offeredId === p.id ? '#16a34a' : P.neutralBg,
                }}
              >
                <Text style={{ color: offeredId === p.id ? '#fff' : P.text }}>{p.name || p.id}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <Text style={{ fontWeight: '600' }}>{t('teams.youRequest')}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
            {tradableReceiverPlayers.map((p) => (
              <TouchableOpacity accessibilityRole="button"
                key={p.id}
                onPress={() => setRequestedId(p.id)}
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 6,
                  borderRadius: 16,
                  backgroundColor: requestedId === p.id ? '#7c3aed' : P.neutralBg,
                }}
              >
                <Text style={{ color: requestedId === p.id ? '#fff' : P.text }}>{p.name || p.id}</Text>
              </TouchableOpacity>
            ))}
          </View>
          <TouchableOpacity accessibilityRole="button"
            onPress={submitTrade}
            disabled={busy}
            style={{ backgroundColor: P.darkBtn, padding: 12, borderRadius: 8, alignItems: 'center' }}
          >
            <Text style={{ color: '#fff', fontWeight: '700' }}>{t('teams.proposeSwap')}</Text>
          </TouchableOpacity>

          {(state.pendingTrades || []).map((tr) => (
            <View key={tr.id} style={{ borderWidth: 1, borderColor: P.cardBorder, borderRadius: 8, padding: 8 }}>
              <Text>
                {managerName[tr.proposerId]} ↔ {managerName[tr.receiverId]}
              </Text>
              <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
                {tr.receiverId === userId && (
                  <>
                    <TouchableOpacity accessibilityRole="button" onPress={() => resolve(tr.id, true)} style={{ backgroundColor: '#16a34a', padding: 8, borderRadius: 6 }}>
                      <Text style={{ color: '#fff' }}>{t('teams.approve')}</Text>
                    </TouchableOpacity>
                    <TouchableOpacity accessibilityRole="button" onPress={() => resolve(tr.id, false)} style={{ backgroundColor: P.neutralBg, padding: 8, borderRadius: 6 }}>
                      <Text>{t('teams.reject')}</Text>
                    </TouchableOpacity>
                  </>
                )}
                {tr.proposerId === userId && (
                  <TouchableOpacity accessibilityRole="button" onPress={() => resolve(tr.id, false)} style={{ backgroundColor: P.neutralBg, padding: 8, borderRadius: 6 }}>
                    <Text>{t('teams.cancel')}</Text>
                  </TouchableOpacity>
                )}
              </View>
            </View>
          ))}
        </View>

        {state.managerPickChatId ? (
          <ManagerPickChat roomId={state.managerPickChatId} />
        ) : null}
      </ScrollView>
    </SafeAreaView>
  );
}

function ManagerPickChat({ roomId }: { roomId: string }) {
  const myName = useMyName();
  const { t } = useTranslation();
  const P = usePalette();
  const { state, actions } = useChatLogic({ roomId, chatName: t('teams.managersChatName') });
  const [text, setText] = useState('');

  return (
    <View style={{ borderWidth: 1, borderColor: P.cardBorder, borderRadius: 12, padding: 12, minHeight: 220 }}>
      <Text style={{ fontWeight: '700', fontSize: 16, marginBottom: 8 }}>{t('teams.managersChat')}</Text>
      <ScrollView style={{ maxHeight: 160, marginBottom: 8 }}>
        {(state.messages || []).slice(-30).map((m: any) => (
          <Text key={m.id || m.tempId} style={{ marginBottom: 4 }}>
            <Text style={{ fontWeight: '700' }}>{m.senderName || m.userId || myName}: </Text>
            {m.text || m.content}
          </Text>
        ))}
      </ScrollView>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <TextInput
          value={text}
          onChangeText={(v) => {
            setText(v);
            actions.setInputValue(v);
          }}
          placeholder={t('teams.messageManagers')}
          style={{ flex: 1, borderWidth: 1, borderColor: P.inputBorder, borderRadius: 8, padding: 10, color: P.text }}
        />
        <TouchableOpacity accessibilityRole="button"
          onPress={() => {
            actions.setInputValue(text);
            setTimeout(() => {
              actions.handleSendMessage();
              setText('');
            }, 0);
          }}
          style={{ backgroundColor: '#2563eb', paddingHorizontal: 14, justifyContent: 'center', borderRadius: 8 }}
        >
          <Text style={{ color: '#fff', fontWeight: '700' }}>{t('teams.send')}</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}
