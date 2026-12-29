import { View, Text, TextInput, FlatList, KeyboardAvoidingView, Platform, TouchableOpacity, Alert, Keyboard } from 'react-native';
import React, { useEffect, useRef, useState, useCallback, useMemo } from 'react';
import { useLocalSearchParams, Stack, useRouter } from 'expo-router';
import { useChatLogic } from '@/hooks/useChatLogic';
import { useAuth, useUser } from '@clerk/clerk-expo';
import { Ionicons } from '@expo/vector-icons';
import { useTranslation } from 'react-i18next';
import { SafeAreaView } from 'react-native-safe-area-context';
import LoadingMotif from '@/components/loading/LoadingMotif';
import MessageBubble from '@/components/chat/MessageBubble';
import ReplyPreview from '@/components/chat/ReplyPreview';
import MessageActionSheet from '@/components/chat/MessageActionSheet';
import { chatsApi, type MessageReportReason } from '@/services/api/chats';
import { usersApi } from '@/services/api/users';
import { ChatMessage } from '@/types/chat';
import SafeImage from '@/components/SafeImage';
import { appAlert } from '@/i18n/appAlert';

export default function ChatScreen() {
    const { t } = useTranslation();
    const { id, name } = useLocalSearchParams<{ id: string, name?: string }>();
    const { user } = useUser();
    const { getToken } = useAuth();
    const router = useRouter();

    const {
        state: {
            messages, isLoading, olderStatus, inputValue, effectiveChatName,
            typingUsers, replyToMessage, editingMessage, isOtherUserOnline,
            avatarByUserId, nameByUserId, otherUserId, isPrivate
        },
        actions: {
            handleSendMessage, setInputValue, setReplyToMessage,
            setEditingMessage, handleDelete, handleReact, handleRetryMessage, handleDiscardMessage,
            handleTyping, handleStopTyping, handleLoadOlder
        }
    } = useChatLogic({ roomId: id, chatName: typeof name === 'string' ? name : Array.isArray(name) ? name[0] : undefined });

    const flatListRef = useRef<FlatList>(null);
    const [keyboardHeight, setKeyboardHeight] = useState(0);
    const isNearBottomRef = useRef(true);

    useEffect(() => {
        isNearBottomRef.current = true;
    }, [id]);

    useEffect(() => {
        const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
        const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';

        const showSubscription = Keyboard.addListener(showEvent, (e) => {
            setKeyboardHeight(e.endCoordinates.height);
        });
        const hideSubscription = Keyboard.addListener(hideEvent, () => {
            setKeyboardHeight(0);
        });
        return () => {
            showSubscription.remove();
            hideSubscription.remove();
        };
    }, []);

    const handlePressUser = useCallback((userId: string) => {
        if (!userId) return;
        router.push(`/user/${userId}`);
    }, [router]);

    // WhatsApp/Telegram-style: long-press opens an overlay with quick reactions + actions.
    const [actionMessage, setActionMessage] = useState<ChatMessage | null>(null);

    const handleLongPress = useCallback((message: ChatMessage) => {
        setActionMessage(message);
    }, []);

    const handleReply = useCallback((message: ChatMessage) => {
        setEditingMessage(null);
        setReplyToMessage(message);
    }, [setReplyToMessage, setEditingMessage]);

    // useChatLogic returns a fresh handleReact every render; read it through a ref so this
    // callback (and MessageBubble's memoized onReact prop) stays stable across keystrokes.
    const handleReactRef = useRef(handleReact);
    handleReactRef.current = handleReact;
    const handleRetryRef = useRef(handleRetryMessage);
    handleRetryRef.current = handleRetryMessage;
    const handleDiscardRef = useRef(handleDiscardMessage);
    handleDiscardRef.current = handleDiscardMessage;
    const retryMessage = useCallback((id: string | number) => handleRetryRef.current(id), []);
    const discardMessage = useCallback((id: string | number) => handleDiscardRef.current(id), []);
    const handleReactToMessage = useCallback((message: ChatMessage, emoji: string) => {
        handleReactRef.current(message.id, emoji);
    }, []);

    const handleEditMessage = useCallback((message: ChatMessage) => {
        setReplyToMessage(null);
        setEditingMessage(message);
        setInputValue(message.text || message.content || '');
    }, [setReplyToMessage, setEditingMessage, setInputValue]);

    const handleDeleteMessage = useCallback((message: ChatMessage) => {
        Alert.alert(t('chat.deleteMessage', "מחק הודעה"), t('chat.deleteConfirm', "האם אתה בטוח?"), [
            { text: t('common.cancel', "ביטול"), style: 'cancel' },
            { text: t('chat.delete', "מחק"), style: 'destructive', onPress: () => handleDelete(message.id) }
        ]);
    }, [handleDelete, t]);

    const handleReportMessage = useCallback(async (message: ChatMessage, reason: MessageReportReason) => {
        let res: { ok: boolean; alreadyReported?: boolean };
        try {
            const token = await getToken();
            if (!token) throw new Error('Not signed in');
            res = await chatsApi.reportMessage(String(message.id), reason, token);
        } catch (e: any) {
            // apiClient only logs; tell the user. A 4xx (e.g. message deleted meanwhile) won't
            // succeed on retry, so it gets its own wording.
            const status = e?.status as number | undefined;
            appAlert(
                t('chat.reportFailedTitle', 'הדיווח לא נשלח'),
                status && status >= 400 && status < 500
                    ? t('chat.reportNotAllowed', 'לא ניתן לדווח על ההודעה הזו (ייתכן שהיא כבר נמחקה).')
                    : t('chat.reportFailedBody', 'משהו השתבש. בדקו את החיבור ונסו שוב.')
            );
            throw e;
        }
        appAlert(
            t('chat.reportSentTitle', 'תודה על הדיווח'),
            res?.alreadyReported
                ? t('chat.reportAlreadySent', 'כבר דיווחת על ההודעה הזו. צוות הניהול יבדוק אותה.')
                : t('chat.reportSentBody', 'הדיווח נשלח לצוות הניהול ויטופל בהקדם.')
        );
    }, [getToken, t]);

    const [blockedIds, setBlockedIds] = useState<Set<string>>(new Set());
    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const token = await getToken();
                if (!token) return;
                const list = await usersApi.getBlockedUsers(token);
                if (!cancelled) setBlockedIds(new Set(list.map((b) => b.id)));
            } catch {
                // Non-fatal: server already filters history; this only hides live messages.
            }
        })();
        return () => { cancelled = true; };
    }, [getToken]);

    const handleBlockUser = useCallback((message: ChatMessage) => {
        const targetId = message.userId || message.senderId;
        if (!targetId) return;
        const name = message.senderName || message.sender?.name || t('chat.thisUser', 'המשתמש');
        Alert.alert(
            t('chat.blockConfirmTitle', 'לחסום את {{name}}?', { name }),
            t('chat.blockConfirmBody', 'לא תראו יותר הודעות ותגובות מהמשתמש הזה, והוא לא יוכל לשלוח לכם הודעות פרטיות או בקשות חברות. אפשר לבטל את החסימה בהגדרות.'),
            [
                { text: t('common.cancel', 'ביטול'), style: 'cancel' },
                {
                    text: t('chat.blockUser', 'חסימת משתמש'),
                    style: 'destructive',
                    onPress: async () => {
                        try {
                            const token = await getToken();
                            if (!token) throw new Error('Not signed in');
                            await usersApi.blockUser(targetId, token);
                            setBlockedIds((prev) => new Set(prev).add(targetId));
                        } catch {
                            appAlert(t('common.error', 'שגיאה'), t('chat.blockFailed', 'החסימה נכשלה. נסו שוב.'));
                        }
                    },
                },
            ]
        );
    }, [getToken, t]);

    const actionMessageSenderId = actionMessage ? (actionMessage.userId || actionMessage.senderId) : undefined;
    const actionMessageIsMe = !!actionMessageSenderId && actionMessageSenderId === user?.id;

    // Newest-first for inverted FlatList — copy+reverse once, never mutate `messages`
    const listData = useMemo(() => {
        const visible = blockedIds.size === 0
            ? messages
            : messages.filter((m) => {
                const sid = m.userId || m.senderId;
                return !(sid && blockedIds.has(sid));
            });
        if (visible.length <= 1) return visible;
        return visible.slice().reverse();
    }, [messages, blockedIds]);

    const handleScroll = useCallback((event: any) => {
        // Inverted list: offset near 0 means visually at the bottom (latest messages)
        const { contentOffset } = event.nativeEvent;
        isNearBottomRef.current = contentOffset.y < 80;
    }, []);

    const renderMessage = useCallback(({ item, index }: { item: ChatMessage; index: number }) => {
        const uid = item.userId || item.senderId;
        const isMe = uid === user?.id;
        // Newest-first: previous index is a newer message — avatar on start of each sender streak
        const newer = listData[index - 1];
        const showAvatar = !isMe && (index === 0 || (newer?.userId || newer?.senderId) !== uid);

        return (
            <MessageBubble
                message={item}
                isMe={!!isMe}
                showAvatar={showAvatar}
                displayName={item.senderName || item.sender?.name || (uid ? nameByUserId[uid] : undefined) || 'User'}
                displayAvatar={item.sender?.image || (uid ? avatarByUserId[uid] : null) || null}
                currentUserId={user?.id}
                onLongPress={handleLongPress}
                onPressUser={handlePressUser}
                onReply={handleReply}
                onReact={handleReactToMessage}
                onRetry={retryMessage}
                onDiscard={discardMessage}
            />
        );
    }, [listData, user?.id, nameByUserId, avatarByUserId, handleLongPress, handlePressUser, handleReply, handleReactToMessage, retryMessage, discardMessage]);

    const keyExtractor = useCallback((item: ChatMessage) => String(item.id), []);

    if (isLoading && messages.length === 0) {
        return (
            <View className="flex-1 justify-center items-center bg-white">
                <LoadingMotif id="message-stack" label={t('chat.loadingChat', 'טוען שיחה…')} />
            </View>
        );
    }

    return (
        <SafeAreaView className="flex-1 bg-white" edges={['top', 'bottom']}>
            <Stack.Screen options={{ headerShown: false }} />
            
            {/* Custom Header */}
            <View className="flex-row items-center px-4 py-3 bg-white border-b border-gray-100 shadow-sm z-10">
                <TouchableOpacity onPress={() => router.back()} className="ms-4 p-2 -me-2 rounded-full active:bg-gray-100" accessibilityRole="button" accessibilityLabel={t('chat.back', 'חזרה')}>
                    <Ionicons name="arrow-back" size={26} color="#111827" />
                </TouchableOpacity>

                <TouchableOpacity accessibilityRole="button"
                    className="flex-row items-center flex-1"
                    disabled={!isPrivate || !otherUserId}
                    onPress={() => otherUserId && handlePressUser(otherUserId)}
                    activeOpacity={0.7}
                >
                    {otherUserId && avatarByUserId[otherUserId] ? (
                        <SafeImage source={{ uri: avatarByUserId[otherUserId]! }} style={{ width: 44, height: 44, borderRadius: 22, marginStart: 12 }} />
                    ) : (
                        <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: '#E5E7EB', marginStart: 12, alignItems: 'center', justifyContent: 'center' }}>
                            <Ionicons name={isPrivate ? "person" : "chatbubbles"} size={24} color="#9CA3AF" />
                        </View>
                    )}
                    <View className="justify-center flex-1">
                        <Text className="font-black text-gray-900 text-xl" numberOfLines={1}>{effectiveChatName}</Text>
                        {isOtherUserOnline && (
                            <View className="flex-row items-center mt-1">
                                <View className="w-2 h-2 rounded-full bg-green-500 ms-1.5" />
                                <Text className="text-xs text-gray-500 font-bold uppercase">{t('chat.onlineNow', 'מחובר כעת')}</Text>
                            </View>
                        )}
                    </View>
                </TouchableOpacity>
            </View>
            <KeyboardAvoidingView
                behavior={Platform.OS === 'ios' ? 'padding' : undefined}
                className="flex-1"
                keyboardVerticalOffset={Platform.OS === 'ios' ? 90 : 0}
                style={Platform.OS === 'android' ? { paddingBottom: keyboardHeight } : {}}
            >
                <FlatList
                    ref={flatListRef}
                    data={listData}
                    inverted
                    keyExtractor={keyExtractor}
                    renderItem={renderMessage}
                    // Inverted: the "end" is the top of the screen, where older messages go.
                    onEndReached={handleLoadOlder}
                    onEndReachedThreshold={0.5}
                    ListFooterComponent={olderStatus === 'idle' ? null : (
                        <TouchableOpacity
                            disabled={olderStatus === 'loading'}
                            onPress={handleLoadOlder}
                            accessibilityRole="button"
                            className="items-center justify-center min-h-[44px]"
                        >
                            <Text className="text-sm text-gray-500 dark:text-cyber-muted">
                                {olderStatus === 'loading'
                                    ? t('chat.loadingOlder', 'טוען הודעות קודמות…')
                                    : t('chat.loadOlderFailed', 'טעינת ההודעות נכשלה. לחצו לניסיון נוסף')}
                            </Text>
                        </TouchableOpacity>
                    )}
                    contentContainerStyle={{ paddingVertical: 20, flexGrow: 1 }}
                    ListEmptyComponent={
                        // Inverted lists flip their children, so counter-flip on both axes to render upright
                        <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', transform: [{ scaleY: -1 }, { scaleX: -1 }], padding: 24 }}>
                            <View className="w-16 h-16 rounded-full bg-brand-mist items-center justify-center mb-4">
                                <Ionicons name="chatbubbles-outline" size={32} color="#059669" />
                            </View>
                            <Text className="text-gray-900 font-bold text-lg text-center mb-1">
                                {t('chat.startConversation', 'התחילו שיחה')}
                            </Text>
                            <Text className="text-gray-500 text-sm text-center">
                                {t('chat.emptyMessages', 'אין הודעות עדיין. תגידו שלום לקבוצה!')}
                            </Text>
                        </View>
                    }
                    initialNumToRender={20}
                    maxToRenderPerBatch={20}
                    windowSize={11}
                    removeClippedSubviews={true}
                    onScroll={handleScroll}
                    scrollEventThrottle={16}
                    maintainVisibleContentPosition={{
                        minIndexForVisible: 0,
                        autoscrollToTopThreshold: 80,
                    }}
                    keyboardShouldPersistTaps="handled"
                    // No scrollToEnd on content size — inverted list already anchors at latest messages
                />

                {typingUsers.size > 0 && (
                    <View className="px-5 py-1">
                        <Text className="text-[10px] italic text-gray-400 font-medium">
                            {Array.from(typingUsers).join(', ')} {typingUsers.size === 1 ? t('chat.isTyping', 'מקליד/ה...') : t('chat.areTyping', 'מקלידים...')}
                        </Text>
                    </View>
                )}

                <ReplyPreview
                    message={replyToMessage}
                    onCancel={() => setReplyToMessage(null)}
                />

                {editingMessage && (
                    <View className="flex-row items-center bg-brand-mist p-3 border-t border-brand-pale">
                        <Ionicons name="pencil" size={16} color="#059669" />
                        <Text className="flex-1 me-2 text-brand text-xs font-bold">{t('chat.editingMessage', 'עורך הודעה')}</Text>
                        <TouchableOpacity onPress={() => { setEditingMessage(null); setInputValue(""); }} accessibilityRole="button" accessibilityLabel={t('chat.cancelEdit', 'ביטול עריכה')}>
                            <Ionicons name="close-circle" size={20} color="#059669" />
                        </TouchableOpacity>
                    </View>
                )}

                <View className="p-4 border-t border-gray-100 flex-row items-end bg-white">
                    <View className="flex-1 bg-gray-50 rounded-3xl px-4 py-2 ms-3 flex-row items-end min-h-[44px] border border-gray-100 shadow-sm shadow-gray-100">
                        <TextInput
                            testID="chat-input"
                            value={inputValue}
                            onChangeText={(text) => {
                                setInputValue(text);
                                if (text.length > 0) handleTyping();
                                else handleStopTyping();
                            }}
                            placeholder={t('chat.typeMessage', 'תכתוב משהו נחמד...')}
                            placeholderTextColor="#9ca3af"
                            className="flex-1 text-gray-900 text-base max-h-32"
                            multiline
                            textAlignVertical="bottom"
                        />
                        <TouchableOpacity className="me-2 mb-1 p-1" accessibilityRole="button" accessibilityLabel={t('chat.emojiPicker', 'הוסף אימוג׳י')}>
                            <Ionicons name="happy-outline" size={24} color="#9ca3af" />
                        </TouchableOpacity>
                    </View>

                    <TouchableOpacity
                        testID="chat-send"
                        accessibilityRole="button"
                        accessibilityLabel={t('chat.send', 'שלח')}
                        onPress={() => {
                            isNearBottomRef.current = true;
                            handleSendMessage();
                            // Inverted: offset 0 is the latest messages
                            requestAnimationFrame(() => {
                                flatListRef.current?.scrollToOffset({ offset: 0, animated: true });
                            });
                        }}
                        disabled={!inputValue.trim()}
                        style={{ width: 48, height: 48 }}
                        className={`rounded-full items-center justify-center shadow-lg ${inputValue.trim() ? 'bg-brand shadow-brand-pale' : 'bg-gray-200 shadow-none'
                            }`}
                    >
                        <Ionicons
                            name={editingMessage ? "checkmark" : "send"}
                            size={20}
                            color="white"
                            style={!editingMessage ? { marginStart: 2 } : {}}
                        />
                    </TouchableOpacity>
                </View>
            </KeyboardAvoidingView>

            <MessageActionSheet
                message={actionMessage}
                isMe={actionMessageIsMe}
                senderName={actionMessage ? (actionMessage.senderName || actionMessage.sender?.name || (actionMessageSenderId ? nameByUserId[actionMessageSenderId] : undefined) || undefined) : undefined}
                currentUserId={user?.id}
                onClose={() => setActionMessage(null)}
                onReact={handleReactToMessage}
                onReply={handleReply}
                onEdit={handleEditMessage}
                onDelete={handleDeleteMessage}
                onReport={handleReportMessage}
                onBlock={handleBlockUser}
            />
        </SafeAreaView>
    );
}
