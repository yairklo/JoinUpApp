import { useEffect, useRef, useState, useCallback } from "react";
import { AppState, AppStateStatus } from "react-native";
import { SocketManager } from "@/services/socketManager";
import { useUser, useAuth } from "@clerk/clerk-expo";
import { useMyName, useMyAvatar } from "@/hooks/useMyAvatar";
import { useChat, HISTORY_PAGE_SIZE } from "@/context/ChatContext";
import { chatsApi, usersApi, gamesApi } from "@/services/api";
import { ChatMessage } from "@/types/chat";
import { SEND_TIMEOUT_MS, markFailed, markPending, discardFailed, applyStatusUpdate } from "@joinup/shared/chatSend";

// NOTE: We import API_BASE from services, but socket still needs it.
// We might want to move socket logic to a service later, but for now hook is fine.

export interface UseChatLogicProps {
    roomId: string;
    chatName?: string;
}

export function useChatLogic({ roomId, chatName }: UseChatLogicProps) {
    const { user } = useUser();
    const myName = useMyName();
    const { imageUrl: myAvatar, hasImage: hasMyAvatar } = useMyAvatar();
    const { getToken } = useAuth();
    const { messagesCache, loadMessages, loadOlderMessages, markChatAsRead, openChat, closeChat } = useChat();

    const [isLoading, setIsLoading] = useState(true);
    const [messages, setMessages] = useState<ChatMessage[]>([]);
    const [inputValue, setInputValue] = useState("");
    const [typingUsers, setTypingUsers] = useState<Set<string>>(new Set());
    const [isOtherUserOnline, setIsOtherUserOnline] = useState(false);
    const [chatDetails, setChatDetails] = useState<any>(null);

    const [replyToMessage, setReplyToMessage] = useState<ChatMessage | null>(null);
    const [editingMessage, setEditingMessage] = useState<ChatMessage | null>(null);
    const [showScrollButton, setShowScrollButton] = useState(false);
    const [unreadNewMessages, setUnreadNewMessages] = useState(0);

    const [avatarByUserId, setAvatarByUserId] = useState<Record<string, string | null>>({});
    const [nameByUserId, setNameByUserId] = useState<Record<string, string>>({});
    const [gameChatTitle, setGameChatTitle] = useState<string | null>(null);

    const messagesEndRef = useRef<any>(null);
    const scrollContainerRef = useRef<any>(null);
    const isUserAtBottomRef = useRef(true);
    const prevMessagesLengthRef = useRef(0);
    const typingTimeoutsRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
    const sendTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
    // Fix #5: track fetched user IDs to prevent re-fetching and cascading re-renders
    const fetchedUserIdsRef = useRef<Set<string>>(new Set());
    const otherUserIdRef = useRef<string | undefined>(undefined);

    const mergeUserCaches = useCallback((
        entries: Array<{ id?: string | null; name?: string | null; image?: string | null; imageUrl?: string | null }>
    ) => {
        const newAvatars: Record<string, string | null> = {};
        const newNames: Record<string, string> = {};
        for (const entry of entries) {
            const id = entry?.id;
            if (!id) continue;
            const name = entry.name ? String(entry.name) : null;
            const image = entry.image ?? entry.imageUrl;
            if (!name && image === undefined) continue;
            if (name || image !== undefined) fetchedUserIdsRef.current.add(id);
            if (name) newNames[id] = name;
            if (image !== undefined) newAvatars[id] = image ?? null;
        }
        if (Object.keys(newAvatars).length) {
            setAvatarByUserId(prev => {
                let changed = false;
                const next = { ...prev };
                for (const [id, image] of Object.entries(newAvatars)) {
                    if (prev[id] !== image) {
                        next[id] = image;
                        changed = true;
                    }
                }
                return changed ? next : prev;
            });
        }
        if (Object.keys(newNames).length) {
            setNameByUserId(prev => {
                let changed = false;
                const next = { ...prev };
                for (const [id, name] of Object.entries(newNames)) {
                    if (prev[id] !== name) {
                        next[id] = name;
                        changed = true;
                    }
                }
                return changed ? next : prev;
            });
        }
    }, []);

    // 0. Register Active Chat globally
    // Use chatDetails.id (resolved ChatRoom UUID) when available, else raw roomId
    const effectiveRoomId = chatDetails?.id || roomId;

    useEffect(() => {
        if (!roomId || roomId === 'global') return;
        openChat(effectiveRoomId);
        return () => closeChat();
    }, [effectiveRoomId, openChat, closeChat]);

    // 1. Resolve Room ID and Fetch Details
    useEffect(() => {
        if (!roomId || roomId === 'global') return;
        const fetchDetails = async () => {
            try {
                const token = await getToken();
                if (!token) return;

                // Try to resolve game first (in case roomId is a gameId)
                let targetId = roomId;
                try {
                    // Use silent=true to avoid logging 404s if it's a private chat ID (not a game)
                    const game = await gamesApi.getGameForChat(roomId, token, true);
                    if (game) {
                        if (game.chatRoomId) targetId = game.chatRoomId;
                        const title = game.title || game.fieldName || null;
                        if (title) setGameChatTitle(String(title));

                        // Seed participant names/avatars from the game roster (no per-user API calls)
                        const roster = (game.participants || []).map((p: any) => ({
                            id: p.id || p.userId,
                            name: p.name,
                            image: p.avatar || p.imageUrl,
                        }));
                        mergeUserCaches(roster);
                    }
                } catch (e) {
                    // Not a game or failed to fetch, stick with roomId
                }

                if (!targetId || targetId === 'undefined' || targetId === 'null') {
                    return;
                }

                const data = await chatsApi.getDetails(targetId, token);
                setChatDetails(data);

                // Seed from chat room participants
                const chatPeople = (data?.participants || []).map((p: any) => ({
                    id: p.userId || p.user?.id,
                    name: p.user?.name,
                    image: p.user?.imageUrl,
                }));
                mergeUserCaches(chatPeople);
            } catch (e: any) {
                // Ignore expected 404 errors to prevent them from showing as popups in LogBox
                if (!e.message?.includes('Route not found') && !e.message?.includes('Chat not found')) {
                    console.error("Failed to fetch chat details", e);
                }
            }
        };
        fetchDetails();
    }, [roomId, mergeUserCaches]); // Removed getToken to prevent re-fetching on every re-render

    // 2b. Older history, one page at a time. A short page means the beginning was reached.
    const [hasOlder, setHasOlder] = useState(false);
    const [olderStatus, setOlderStatus] = useState<"idle" | "loading" | "error">("idle");
    const loadingOlderRef = useRef(false);
    const roomIdRef = useRef(roomId);
    roomIdRef.current = roomId;

    const handleLoadOlder = async () => {
        const oldest = messagesRef.current.find(m => m.status !== 'failed' && m.status !== 'pending');
        if (!oldest || loadingOlderRef.current) return;
        loadingOlderRef.current = true;
        setOlderStatus("loading");
        try {
            const older = await loadOlderMessages(roomId, String(oldest.id));
            if (roomIdRef.current !== roomId) return; // the user moved to another chat meanwhile
            setHasOlder(older.length >= HISTORY_PAGE_SIZE);
            setMessages(prev => {
                const known = new Set(prev.map(m => String(m.id)));
                const fresh = older.filter(m => !known.has(String(m.id)));
                // Prepended history is not "new messages": keep the counter and auto-scroll quiet.
                prevMessagesLengthRef.current = prev.length + fresh.length;
                return fresh.length ? [...fresh, ...prev] : prev;
            });
            setOlderStatus("idle");
        } catch {
            setOlderStatus("error");
        } finally {
            loadingOlderRef.current = false;
        }
    };

    // 2. Load Messages
    useEffect(() => {
        if (!roomId) return;
        if (messagesCache[roomId]) {
            setMessages(messagesCache[roomId]);
            setIsLoading(false);
            prevMessagesLengthRef.current = messagesCache[roomId].length;
        }

        const initMessages = async () => {
            if (!messagesCache[roomId]) {
                setIsLoading(true);
            }
            try {
                const msgs = await loadMessages(roomId, true);
                setMessages(msgs);
                setHasOlder(msgs.length >= HISTORY_PAGE_SIZE);
                prevMessagesLengthRef.current = msgs.length;
            } catch (e) {
                console.error("Failed to load messages", e);
            } finally {
                setIsLoading(false);
            }
        };
        initMessages();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [roomId]);

    // Derived before socket effect — avoid TDZ and keep presence via ref so listeners don't remount
    const isPrivate = chatDetails?.type?.toUpperCase() === 'PRIVATE';
    const otherParticipant = isPrivate
        ? chatDetails?.participants?.find((p: any) => p.userId !== user?.id)
        : null;
    const otherUserId = otherParticipant?.userId as string | undefined;
    const otherUserAvatar = otherParticipant?.user?.imageUrl;
    otherUserIdRef.current = otherUserId;

    // 3. Socket Logic via Singleton
    useEffect(() => {
        if (!user?.id || !roomId) return;

        // Use the resolved ChatRoom UUID (effectiveRoomId) so typing/messages reach
        // the correct socket room. Falls back to raw roomId on first render (before
        // chatDetails loads), and re-runs when chatDetails resolves.
        const joinRoom = () => {
            // Soft room join only — do NOT ensureConnected() here (that raced AuthGuard connect)
            SocketManager.emit("joinRoom", effectiveRoomId);
            if (effectiveRoomId !== roomId) {
                SocketManager.emit("joinRoom", roomId);
            }
            SocketManager.emit("markAsRead", { roomId: effectiveRoomId, userId: user?.id });
            markChatAsRead(effectiveRoomId);
            if (roomId !== effectiveRoomId) markChatAsRead(roomId);
        };

        if (SocketManager.connected) {
            joinRoom();
        }

        const unsubscribeConnect = SocketManager.on("connect", joinRoom);

        const onAppStateChange = (next: AppStateStatus) => {
            if (next !== 'active') return;
            if (SocketManager.connected) {
                joinRoom();
            } else {
                // Soft wake; joinRoom runs from the 'connect' listener
                SocketManager.ensureConnected();
            }
        };
        const appSub = AppState.addEventListener('change', onAppStateChange);

        const unsubscribePresence = SocketManager.on('presence:update', ({ userId: uid, isOnline }) => {
            if (uid === otherUserIdRef.current) setIsOtherUserOnline(isOnline);
        });

        const unsubscribeTypingStart = SocketManager.on('typing:start', ({ chatId, userName, senderId }) => {
            // Allow both roomId and effectiveRoomId to prevent typing events from being ignored
            if (String(chatId) !== String(roomId) && String(chatId) !== String(effectiveRoomId)) return;
            if (String(senderId) === String(user?.id)) return;
            const name = userName || "Someone";
            if (typingTimeoutsRef.current[senderId]) clearTimeout(typingTimeoutsRef.current[senderId]);
            setTypingUsers(prev => { const next = new Set(prev); next.add(name); return next; });
            typingTimeoutsRef.current[senderId] = setTimeout(() => {
                setTypingUsers(prev => { const next = new Set(prev); next.delete(name); return next; });
                delete typingTimeoutsRef.current[senderId];
            }, 3000);
        });

        const unsubscribeTypingStop = SocketManager.on('typing:stop', ({ chatId, userName, senderId }) => {
            if (String(chatId) !== String(roomId) && String(chatId) !== String(effectiveRoomId)) return;
            if (String(senderId) === String(user?.id)) return;
            const name = userName || "Someone";
            if (typingTimeoutsRef.current[senderId]) clearTimeout(typingTimeoutsRef.current[senderId]);
            setTypingUsers(prev => { const next = new Set(prev); next.delete(name); return next; });
            delete typingTimeoutsRef.current[senderId];
        });

        const unsubscribeMessage = SocketManager.on("message", (incomingMsg: ChatMessage) => {
            // Accept messages for either the raw roomId or the resolved chatRoom UUID
            if (incomingMsg.roomId &&
                String(incomingMsg.roomId) !== String(roomId) &&
                String(incomingMsg.roomId) !== String(effectiveRoomId)) return;
            if (incomingMsg.tempId) clearSendTimer(incomingMsg.tempId);

            setMessages(prev => {
                const matchIndex = prev.findIndex(m => {
                    const idMatch = String(m.id) === String(incomingMsg.id);
                    const tempMatch = incomingMsg.tempId && (String(m.id) == String(incomingMsg.tempId));
                    return idMatch || tempMatch;
                });
                if (matchIndex > -1) {
                    const existingMsg = prev[matchIndex];
                    const safeReply = existingMsg.replyTo || incomingMsg.replyTo;
                    const newMessages = [...prev];
                    newMessages[matchIndex] = { ...incomingMsg, status: incomingMsg.status || 'sent', sender: existingMsg.sender || incomingMsg.sender, replyTo: safeReply };
                    return newMessages;
                } else {
                    return [...prev, incomingMsg];
                }
            });
            if (incomingMsg.userId !== user?.id) {
                SocketManager.emit("markAsRead", { roomId: effectiveRoomId, userId: user?.id });
                markChatAsRead(effectiveRoomId);
                if (roomId !== effectiveRoomId) markChatAsRead(roomId);
            }
        });

        const unsubscribeMessageUpdated = SocketManager.on("messageUpdated", (payload) => {
            if (!payload.roomId || payload.roomId === roomId || payload.roomId === effectiveRoomId) {
                setMessages(prev => prev.map(m => m.id === payload.id ? { ...m, text: payload.text, isEdited: payload.isEdited } : m));
            }
        });

        const unsubscribeMessageDeleted = SocketManager.on("messageDeleted", (payload) => {
            if (payload.roomId && String(payload.roomId) !== String(roomId) && String(payload.roomId) !== String(effectiveRoomId)) return;
            setMessages(prev => prev.map(msg => String(msg.id) === String(payload.id) ? { ...msg, isDeleted: true, text: "[Content Removed]", status: 'rejected' } : msg));
        });

        const unsubscribeMessageReaction = SocketManager.on("messageReaction", (payload) => {
            if (!payload.roomId || payload.roomId === roomId || payload.roomId === effectiveRoomId) {
                setMessages((prev) => prev.map(m => (String(m.id) === String(payload.messageId)) ? { ...m, reactions: payload.reactions } : m));
            }
        });

        // Server could not accept the message (not a moderation block - that arrives as status 'blocked').
        const unsubscribeMessageFailed = SocketManager.on("messageFailed", (payload: { tempId?: string | number; roomId?: string; retryable?: boolean }) => {
            if (payload.roomId && String(payload.roomId) !== String(roomId) && String(payload.roomId) !== String(effectiveRoomId)) return;
            if (payload.tempId === undefined || payload.tempId === null) return;
            clearSendTimer(payload.tempId);
            setMessages(prev => markFailed(prev, payload.tempId as string | number, payload.retryable !== false));
        });

        const unsubscribeMessageStatusUpdate = SocketManager.on("messageStatusUpdate", (payload) => {
            if (payload.roomId === roomId || payload.roomId === effectiveRoomId) {
                setMessages(prev => applyStatusUpdate(prev, user?.id, payload.status));
            }
        });

        return () => {
            unsubscribeConnect();
            appSub.remove();
            unsubscribePresence();
            unsubscribeTypingStart();
            unsubscribeTypingStop();
            unsubscribeMessage();
            unsubscribeMessageFailed();
            unsubscribeMessageUpdated();
            unsubscribeMessageDeleted();
            unsubscribeMessageReaction();
            unsubscribeMessageStatusUpdate();
            Object.values(typingTimeoutsRef.current).forEach(clearTimeout);
            typingTimeoutsRef.current = {};
            // Do NOT emit leaveRoom here — that would eject the user from the Socket.io
            // room entirely, breaking ChatContext typing indicators on the chat list.
            // The user should stay passively joined (via joinChats) even when not
            // actively viewing this chat screen.
        };
    }, [effectiveRoomId, roomId, user?.id, markChatAsRead]); // otherUserId via ref — no remount on presence target resolve

    // Keep local message list in sync when ChatContext cache receives socket updates for this room
    useEffect(() => {
        const cached = messagesCache[roomId] || messagesCache[effectiveRoomId];
        if (!cached || cached.length === 0) return;
        setMessages(prev => {
            if (cached.length <= prev.length) return prev;
            // Prefer cache only when it grew (missed live event); avoid clobbering optimistic sends
            const prevIds = new Set(prev.map(m => String(m.id)));
            const hasNew = cached.some(m => !prevIds.has(String(m.id)));
            return hasNew && cached.length >= prev.length ? cached : prev;
        });
    }, [messagesCache, roomId, effectiveRoomId]);

    // 4. Hydrate Users from message payload / participants cache.
    // Only fall back to profile API for IDs still missing after seeding.
    useEffect(() => {
        // Prefer sender data already embedded on each message
        mergeUserCaches(
            messages.map(m => ({
                id: m.userId || m.senderId || m.sender?.id,
                name: m.senderName || m.sender?.name,
                image: m.sender?.image,
            }))
        );

        const missing = [...new Set(
            messages.map(m => m.userId || m.senderId).filter((id): id is string => !!id)
        )].filter(id => !fetchedUserIdsRef.current.has(id));

        if (missing.length === 0) return;

        missing.forEach(id => fetchedUserIdsRef.current.add(id));

        const hydrateUsers = async () => {
            const token = await getToken();
            if (!token) return;

            const results = await Promise.allSettled(
                missing.map(uid => usersApi.getProfile(uid, token).then(u => ({ uid, u })))
            );

            const newAvatars: Record<string, string | null> = {};
            const newNames: Record<string, string> = {};
            results.forEach(r => {
                if (r.status === 'fulfilled') {
                    const { uid, u } = r.value;
                    newAvatars[uid] = u?.imageUrl || null;
                    if (u?.name) newNames[uid] = String(u.name);
                }
            });

            setAvatarByUserId(prev => ({ ...prev, ...newAvatars }));
            setNameByUserId(prev => ({ ...prev, ...newNames }));
        };
        hydrateUsers();
    }, [messages, mergeUserCaches, getToken]);


    const effectiveChatName =
        chatName
        || gameChatTitle
        || (isPrivate ? otherParticipant?.user?.name : null)
        || (roomId === "global" ? "Global Chat" : null)
        || (isPrivate ? "Chat" : "Game Chat");

    // A confirmed message (or a failure) clears the timer; no response at all => mark failed so the
    // user can retry instead of staring at a single "sending" tick forever. If the server did store
    // it, the late echo (matched by tempId) replaces the failed state, and a retry is de-duplicated
    // server-side (which re-sends the stored echo).
    function clearSendTimer(id: string | number) {
        const k = String(id);
        if (sendTimersRef.current[k]) { clearTimeout(sendTimersRef.current[k]); delete sendTimersRef.current[k]; }
    }
    useEffect(() => () => { Object.values(sendTimersRef.current).forEach(clearTimeout); }, []);

    // Kept in sync synchronously so a fast double tap on "retry" can't send twice (state is async).
    const messagesRef = useRef<ChatMessage[]>([]);
    messagesRef.current = messages;

    const emitMessage = (msg: ChatMessage) => {
        if (!SocketManager.connected) { setMessages(prev => markFailed(prev, msg.id)); return; }
        clearSendTimer(msg.id);
        sendTimersRef.current[String(msg.id)] = setTimeout(() => {
            delete sendTimersRef.current[String(msg.id)];
            setMessages(prev => markFailed(prev, msg.id));
        }, SEND_TIMEOUT_MS);
        // Always use effectiveRoomId (resolved ChatRoom UUID) so the server routes correctly
        SocketManager.emit("message", { text: msg.text, roomId: effectiveRoomId, userId: user?.id, replyTo: msg.replyTo, status: "sent", tempId: msg.id });
    };

    const handleRetryMessage = (id: string | number) => {
        const msg = messagesRef.current.find(m => String(m.id) === String(id));
        if (!msg || msg.status !== 'failed' || msg.retryable === false) return;
        const next = markPending(messagesRef.current, id);
        messagesRef.current = next;
        setMessages(next);
        emitMessage(msg);
    };

    const handleDiscardMessage = (id: string | number) => {
        clearSendTimer(id);
        setMessages(prev => discardFailed(prev, id));
    };

    // Actions
    const handleSendMessage = () => {
        const trimmed = inputValue.trim();
        if (!trimmed) return;

        if (editingMessage) {
            SocketManager.emit("editMessage", { messageId: editingMessage.id, text: trimmed, roomId: effectiveRoomId });
            setEditingMessage(null);
        } else {
            const optimisticId = Date.now();
            const optimisticMessage: ChatMessage & { content: string } = {
                id: optimisticId, text: trimmed, content: trimmed, roomId: effectiveRoomId,
                userId: user?.id || "anon", senderId: user?.id || "anon", senderName: myName || "Me",
                ts: new Date().toISOString(), status: "pending",
                sender: { id: user?.id, name: myName || undefined, image: (hasMyAvatar ? myAvatar : undefined) },
                replyTo: replyToMessage ? {
                    id: replyToMessage.id, text: replyToMessage.text,
                    senderName: replyToMessage.sender?.name || replyToMessage.senderName || "User"
                } : undefined
            };
            setMessages((prev) => [...prev, optimisticMessage]);

            emitMessage(optimisticMessage);
        }
        setInputValue("");
        setReplyToMessage(null);
        SocketManager.emit("typing", { isTyping: false, roomId: effectiveRoomId, userName: myName || undefined });
    };

    const handleTyping = () => {
        // Use effectiveRoomId so typing events reach the correct socket room
        SocketManager.emit("typing", { isTyping: true, roomId: effectiveRoomId, userName: myName || undefined });
    };

    const handleStopTyping = () => {
        SocketManager.emit("typing", { isTyping: false, roomId: effectiveRoomId, userName: myName || undefined });
    };

    return {
        state: {
            messages, isLoading, olderStatus, inputValue, typingUsers, isOtherUserOnline,
            chatDetails, replyToMessage, editingMessage,
            showScrollButton, unreadNewMessages,
            effectiveChatName, otherUserAvatar, isPrivate, otherUserId,
            avatarByUserId, nameByUserId
        },
        refs: { messagesEndRef, scrollContainerRef, isUserAtBottomRef, prevMessagesLengthRef },
        actions: {
            setInputValue, setReplyToMessage, setEditingMessage,
            setShowScrollButton, setUnreadNewMessages,
            handleSendMessage, handleRetryMessage, handleDiscardMessage, handleTyping, handleStopTyping,
            // Called by the list whenever its far end is near, so it is a no-op once nothing is left.
            handleLoadOlder: () => { if (hasOlder) void handleLoadOlder(); },
            handleDelete: (id: string | number) => SocketManager.emit("deleteMessage", { messageId: id, roomId: effectiveRoomId }),
            handleReact: (id: string | number, emoji: string) => SocketManager.emit("addReaction", { messageId: id, emoji, userId: user?.id, roomId: effectiveRoomId }),
        }
    };
}
