import { View, Text, RefreshControl, TouchableOpacity, ScrollView, Platform, I18nManager } from 'react-native';
import React, { useCallback, useMemo, useState } from 'react';
import { useGamesByDate } from '@/hooks/useGamesByDate';
import { useRouter } from 'expo-router';
import { Game } from '@/types/game';
import { useUser } from '@clerk/clerk-expo';
import { useMyName } from '@/hooks/useMyAvatar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import GameCard from '@/components/GameCard';
import JoinGameButton from '@/components/JoinGameButton';
import LeaveGameButton from '@/components/LeaveGameButton';
import GamesDateNav from '@/components/GamesDateNav';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import MyGamesSection from '@/components/MyGamesSection';
import SeriesSection from '@/components/SeriesSection';
import MySeriesRail from '@/components/MySeriesRail';
import TournamentsSection from '@/components/tournaments/TournamentsSection';
import ManageSection from '@/components/ManageSection';
import { useManageOverview } from '@/hooks/useManageOverview';
import GamesByCitySection from '@/components/GamesByCitySection';
import GamesByFriendsSection from '@/components/GamesByFriendsSection';
import GlobalSearchOmnibar from '@/components/GlobalSearchOmnibar';
import LoadingMotif from '@/components/loading/LoadingMotif';
import { SPORT_MAPPING } from '@/utils/sports';

const BRAND = '#059669';

export default function HomeScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const today = new Date().toISOString().split('T')[0];
  const { games, loading, refreshGames, selectedDate, setSelectedDate, error } = useGamesByDate(today);
  const { user } = useUser();
  const myFirstName = useMyName().split(' ')[0];
  const insets = useSafeAreaInsets();
  const manage = useManageOverview();
  const [refreshing, setRefreshing] = useState(false);
  const [selectedSport, setSelectedSport] = useState('ALL');

  const sportsList = useMemo(() => [
    { id: 'ALL', label: t('sports.all', 'הכל') },
    ...Object.keys(SPORT_MAPPING).map(key => ({
      id: key,
      label: t('sports.' + key.toLowerCase(), SPORT_MAPPING[key])
    }))
  ], [t]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await Promise.all([refreshGames(), manage.refresh()]);
    } finally {
      setRefreshing(false);
    }
  }, [refreshGames, manage.refresh]);

  const filteredGames = useMemo(() => {
    if (!games) return [];
    if (selectedSport === 'ALL') return games;
    return games.filter((g: Game) => g.sport === selectedSport);
  }, [games, selectedSport]);

  const cappedGames = useMemo(() => filteredGames.slice(0, 3), [filteredGames]);

  const renderGameItem = useCallback((item: Game) => {
    const isJoined =
      item.viewerParticipationStatus === 'CONFIRMED' ||
      item.participants?.some(p => p.id === user?.id);

    return (
      <View key={item.id} className="px-5 mb-4">
        <GameCard titleLines={1} game={item} isJoined={!!isJoined}>
          <View className="w-full">
            {isJoined ? (
              <LeaveGameButton gameId={item.id} onLeft={() => { }} organizerId={item.organizerId} participants={item.participants} />
            ) : (
                            <JoinGameButton
                                gameId={item.id}
                                registrationOpensAt={item.registrationOpensAt}
                                joinPolicy={item.joinPolicy}
                                viewerParticipationStatus={item.viewerParticipationStatus}
                                waitlistOfferPending={item.waitlistOfferPending}
                                lotteryEnabled={!!item.lotteryEnabled}
                                lotteryPending={!!item.lotteryPending}
                                lotteryAt={item.lotteryAt}
                                isFull={item.currentPlayers >= item.maxPlayers}
                                onJoined={() => { }}
                            />
            )}
          </View>
        </GameCard>
      </View>
    );
  }, [user]);

  return (
    <View className="flex-1 bg-brand-mist/40 dark:bg-cyber-bg">
      <ScrollView
        className="flex-1"
        contentContainerStyle={{ paddingVertical: 10, paddingBottom: 80 }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={BRAND} />
        }
      >
        {/* Compact welcome / brand hero with quick CTA */}
        <View className="mx-5 mb-4 rounded-3xl overflow-hidden bg-brand-dark px-5 py-5">
          <View className="flex-row items-center justify-between">
            <View className="flex-1 pr-2">
              <Text className="text-brand-pale font-bold text-xs uppercase tracking-widest mb-1">
                {t('home.welcomeBack')}
              </Text>
              <Text className="text-2xl font-black text-white mb-1">
                {t('home.greeting', { name: myFirstName || t('home.friend') })}
              </Text>
              <Text className="text-brand-pale/90 text-sm leading-5">
                {t('home.tagline')}
              </Text>
            </View>
            <TouchableOpacity accessibilityRole="button"
              onPress={() => router.push('/game/new')}
              className="bg-brand py-2.5 px-3 rounded-2xl flex-row items-center border border-brand-light/30 shadow-sm"
              activeOpacity={0.8}
            >
              <Ionicons name="add" size={18} color="#fff" />
              <Text className="text-white font-bold text-xs ml-1">
                {t('newGame.createGame', 'צור משחק')}
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        <GlobalSearchOmnibar />

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          className="mb-4"
          contentContainerStyle={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, paddingBottom: 8 }}
        >
          {sportsList.map((s) => {
            const isActive = selectedSport === s.id;
            return (
              <TouchableOpacity accessibilityRole="button"
                key={s.id}
                onPress={() => setSelectedSport(s.id)}
                style={{ flexShrink: 0, flexGrow: 0, alignSelf: 'center' }}
                className={`w-auto px-4 py-2 rounded-full mr-3 border ${
                  isActive
                    ? 'bg-brand border-brand'
                    : 'bg-white dark:bg-cyber-card border-gray-200 dark:border-cyber-border'
                }`}
              >
                <Text className={`font-bold text-sm ${isActive ? 'text-white' : 'text-gray-600 dark:text-cyber-muted'}`}>
                  {s.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        <ManageSection overview={manage.data} />
        <MySeriesRail />
        <MyGamesSection />
        <TournamentsSection />
        <SeriesSection />
        <GamesByCitySection sportFilter={selectedSport !== 'ALL' ? selectedSport : undefined} />
        <GamesByFriendsSection sportFilter={selectedSport !== 'ALL' ? selectedSport : undefined} />
        <GamesDateNav selectedDate={selectedDate} onSelectDate={setSelectedDate} />

        {error && games.length === 0 && !loading ? (
          <View className="mx-5 mb-4 p-4 rounded-2xl bg-amber-50 border border-amber-200">
            <Text className="text-amber-900 text-sm text-center">{error}</Text>
          </View>
        ) : null}

        {loading && games.length === 0 ? (
          <View className="py-10 items-center justify-center">
            <LoadingMotif id="kickoff-ripple" label={t('home.loadingGames', 'טוען משחקים…')} />
          </View>
        ) : cappedGames.length > 0 ? (
          <View className="mt-2">
            {cappedGames.map(renderGameItem)}

            {filteredGames.length > 3 && (
              <TouchableOpacity accessibilityRole="button"
                onPress={() => router.push({ pathname: '/(tabs)/search', params: { date: selectedDate, hideMap: 'true', sport: selectedSport !== 'ALL' ? selectedSport : undefined } })}
                className="mx-5 mb-4 p-4 rounded-2xl border border-brand-pale bg-brand-mist items-center"
              >
                <Text className="text-brand-dark font-bold text-center">
                  {t('home.showAll', { count: filteredGames.length, defaultValue: `הצג הכל (${filteredGames.length})` })}
                </Text>
              </TouchableOpacity>
            )}
          </View>
        ) : (
          <View className="items-center justify-center py-20 px-10">
            <View className="w-20 h-20 bg-brand-mist rounded-full items-center justify-center mb-4">
              <Ionicons name="calendar-outline" size={32} color={BRAND} />
            </View>
            <Text className="text-gray-900 dark:text-cyber-text font-black text-xl text-center">{t("home.noGamesToday")}</Text>
            <Text className="text-gray-500 dark:text-cyber-muted text-center mt-2 leading-5">
              {t("home.noGamesDesc")}
            </Text>
            <TouchableOpacity accessibilityRole="button"
              onPress={() => setSelectedDate(today)}
              className="mt-6 bg-brand-mist px-6 py-3 rounded-2xl"
            >
              <Text className="text-brand-dark font-bold">{t("home.backToToday")}</Text>
            </TouchableOpacity>
          </View>
        )}
      </ScrollView>

      {/* Extended Floating "create game" button */}
      <TouchableOpacity
        testID="home-create-game"
        onPress={() => router.push('/game/new')}
        accessibilityRole="button"
        accessibilityLabel={t('newGame.createGame', 'צור משחק')}
        activeOpacity={0.88}
        style={{
          position: 'absolute',
          ...(I18nManager.isRTL ? { left: 20 } : { right: 20 }),
          bottom: 16,
          height: 44,
          paddingHorizontal: 16,
          borderRadius: 22,
          backgroundColor: BRAND,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'center',
          ...Platform.select({
            ios: {
              shadowColor: '#059669',
              shadowOpacity: 0.45,
              shadowRadius: 10,
              shadowOffset: { width: 0, height: 6 },
            },
            android: { elevation: 8 },
          }),
        }}
      >
        <Ionicons name="add" size={22} color="#fff" />
        <Text className="text-white font-black text-sm ml-1.5">
          {t('newGame.createGame', 'צור משחק')}
        </Text>
      </TouchableOpacity>
    </View>
  );
}
