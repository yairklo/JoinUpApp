import { useEffect, useRef, useState, useCallback, useLayoutEffect } from "react";
import { Socket } from "socket.io-client";
import { useUser, useAuth } from "@clerk/nextjs";
import { useMyName, useMyAvatar } from "@/hooks/useMyAvatar";
import { useChat, HISTORY_PAGE_SIZE } from "@/context/ChatContext";
import { chatsApi, usersApi } from "@/services/api";
import { ChatMessage, Reaction, MessageStatus } from "@/components/types";
import { useSocket } from "@/context/SocketContext";
import { canMarkRead, syncReadState } from "@/utils/chatRead";
import { publicDisplayName } from "@/utils/publicName";
import { SEND_TIMEOUT_MS, markFailed, markPending, discardFailed, applyStatusUpdate } from "@joinup/shared/chatSend";

// Mirrors MAX_MESSAGE_LENGTH in server/services/chatSafety.js.
export const MAX_MESSAGE_LENGTH = 2000;
const RECONNECT_WAIT_MS = 6000;
// Server remembers tempIds for 5 minutes (server/index.js TEMP_ID_TTL_MS).
const DEDUPE_WINDOW_MS = 5 * 60 * 1000;
const FLUSH_BURST = 5;
// Scoped by user so a shared browser never shows one account's unsent texts to another.
const failedStoreKey = (userId: string, roomId: string) => `joinup:chat:unsent:${userId}:${roomId}`;

export interface UseChatLogicProps {
    roomId: string;
    chatName?: string;
    /** True while the chat is mounted but not on screen (e.g. the floating widget is minimized). */
    suspended?: boolean;
}

export function useChatLogic({ roomId, chatName, suspended = false }: UseChatLogicProps) {
    const { user } = useUser();
    const myName = useMyName();
    const myAvatar = useMyAvatar();
    const { getToken, isLoaded, isSignedIn } = useAuth();
    const { messagesCache, loadMessages, loadOlderMessages } = useChat();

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
    const { socket: socketInstance, isConnected } = useSocket();

    const [avatarByUserId, setAvatarByUserId] = useState<Record<string, string | null>>({});
    const [nameByUserId, setNameByUserId] = useState<Record<string, string>>({});

    const messagesEndRef = useRef<HTMLDivElement>(null);
    const scrollContainerRef = useRef<HTMLDivElement>(null);
    const isUserAtBottomRef = useRef(true);
    const prevMessagesLengthRef = useRef(0);
    const typingTimeoutsRef = useRef<Record<string, NodeJS.Timeout>>({});
    // Messages count as "read" only when the user can actually see this chat.
    const suspendedRef = useRef(suspended);
    suspendedRef.current = suspended;
    const canReadNow = () =>
        typeof document !== "undefined" && canMarkRead(suspendedRef.current, document.visibilityState);
    const sendTimersRef = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
    // Room whose locally-saved unsent messages were already merged into `messages`.
    const [restoredRoom, setRestoredRoom] = useState<string | null>(null);
    // Room whose history is what `messages` currently holds (restore/persist must not run before this
    // matches roomId, or one room's list would be written under another room's key).
    const [loadedRoom, setLoadedRoom] = useState<string | null>(null);

    // 1. Fetch Chat Details
    useEffect(() => {
        if (!roomId || roomId === 'global') return;
        // Wait for Clerk to finish loading before requesting a token. Firing this on the very
        // first mount (e.g. the embedded game-chat panel, which mounts as part of the initial
        // page paint) can race Clerk's client-side bootstrap: getToken() resolves to nothing,
        // the request never retries since `roomId` doesn't change again, and the panel is left
        // permanently blank until a manual re-navigation. Re-running once `isLoaded` flips to
        // true fixes that without affecting the floating popup, which only mounts after the
        // user opens it (by which time Clerk is already loaded).
        if (!isLoaded || !isSignedIn) return;
        const fetchDetails = async () => {
            try {
                const token = await getToken();
                if (!token) return;
                const data = await chatsApi.getDetails(roomId, token);
                setChatDetails(data);
            } catch (e) {
                console.error("Failed to fetch chat details", e);
            }
        };
        fetchDetails();
        // getToken intentionally omitted: not referentially stable across renders, and
        // isLoaded/isSignedIn already capture the states we need to react to.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [roomId, isLoaded, isSignedIn]);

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
            setHasOlder(messagesCache[roomId].length >= HISTORY_PAGE_SIZE);
            setLoadedRoom(roomId);
            setIsLoading(false);
            prevMessagesLengthRef.current = messagesCache[roomId].length;
            return;
        }

        // Same race as above: don't attempt the authenticated history fetch until Clerk is
        // ready. isLoading stays true (spinner shown) until this effect re-fires with
        // isLoaded === true, instead of resolving once against a missing/invalid token and
        // permanently settling on an empty message list.
        if (!isLoaded || !isSignedIn) return;

        const initMessages = async () => {
            if (messagesCache[roomId]) return;
            setIsLoading(true);
            try {
                const msgs = await loadMessages(roomId);
                setMessages(msgs);
                setHasOlder(msgs.length >= HISTORY_PAGE_SIZE);
                setLoadedRoom(roomId);
                prevMessagesLengthRef.current = msgs.length;
            } catch (e) {
                console.error("Failed to load messages", e);
            } finally {
                setIsLoading(false);
            }
        };
        initMessages();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [roomId, isLoaded, isSignedIn]);

    // Unsent messages survive a refresh/navigation: restore them once the history is loaded...
    useEffect(() => {
        if (isLoading || !roomId || !user?.id || loadedRoom !== roomId || restoredRoom === roomId) return;
        let saved: ChatMessage[] = [];
        try {
            const raw = localStorage.getItem(failedStoreKey(user.id, roomId));
            const parsed = raw ? JSON.parse(raw) : [];
            if (Array.isArray(parsed)) saved = parsed;
        } catch { /* storage unavailable or corrupt: nothing to restore */ }
        if (saved.length) {
            setMessages(prev => {
                const known = new Set(prev.map(m => String(m.id)));
                const restored = saved.filter(m => !known.has(String(m.id)));
                return restored.length ? [...prev, ...restored] : prev;
            });
        }
        setRestoredRoom(roomId);
    }, [isLoading, roomId, restoredRoom, loadedRoom, user?.id]);

    // ...and are re-saved whenever the list changes (cleared once they are sent or discarded).
    useEffect(() => {
        if (restoredRoom !== roomId || loadedRoom !== roomId || !roomId || !user?.id) return;
        try {
            const unsent = messages
                .filter(m => m.userId === user.id && m.status === 'failed');
            if (unsent.length) localStorage.setItem(failedStoreKey(user.id, roomId), JSON.stringify(unsent));
            else localStorage.removeItem(failedStoreKey(user.id, roomId));
        } catch { /* storage full/blocked: best effort */ }
    }, [messages, restoredRoom, loadedRoom, roomId, user?.id]);

    // Helper Props for UI
    const isPrivate = chatDetails?.type?.toUpperCase() === 'PRIVATE';
    const otherParticipant = isPrivate ? chatDetails?.participants?.find((p: any) => p.userId !== user?.id) : null;
    const otherUserId = otherParticipant?.userId;
    const otherUserAvatar = otherParticipant?.user?.imageUrl;
    const rawChatName = chatName || (isPrivate ? otherParticipant?.user?.name : null);
    const effectiveChatName = publicDisplayName(
        rawChatName,
        roomId === "global" ? "Global Chat" : (isPrivate ? "משתמש" : "Game Chat")
    );

    // 3. Socket Logic
    useEffect(() => {
        if (!socketInstance || !isConnected || !roomId || !user?.id) return;

        // Emit initial setup
        socketInstance.emit("joinRoom", roomId);
        syncReadState(socketInstance, roomId, user.id, canReadNow());
        // Presence is pushed only to subscribers; the server answers with the current state right away.
        if (otherUserId) socketInstance.emit("subscribePresence", otherUserId);

        // Event Handlers
        const handlePresenceUpdate = ({ userId: uid, isOnline }: any) => {
            if (uid === otherUserId) setIsOtherUserOnline(isOnline);
        };

        const handleTypingStart = ({ chatId, userName, senderId }: any) => {
            if (String(chatId) !== String(roomId)) return;
            if (String(senderId) === String(user?.id)) return;
            const name = userName || "Someone";
            if (typingTimeoutsRef.current[senderId]) clearTimeout(typingTimeoutsRef.current[senderId]);
            setTypingUsers(prev => { const next = new Set(prev); next.add(name); return next; });
            typingTimeoutsRef.current[senderId] = setTimeout(() => {
                setTypingUsers(prev => { const next = new Set(prev); next.delete(name); return next; });
            }, 3000);
        };

        const handleTypingStop = ({ chatId, userName, senderId }: any) => {
            if (String(chatId) !== String(roomId)) return;
            if (String(senderId) === String(user?.id)) return;
            const name = userName || "Someone";
            if (typingTimeoutsRef.current[senderId]) clearTimeout(typingTimeoutsRef.current[senderId]);
            setTypingUsers(prev => { const next = new Set(prev); next.delete(name); return next; });
        };

        const handleMessage = (incomingMsg: ChatMessage) => {
            if (incomingMsg.roomId && String(incomingMsg.roomId) !== String(roomId)) return;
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
            if (incomingMsg.userId !== user?.id) syncReadState(socketInstance, roomId, user?.id, canReadNow());
        };

        const handleMessageUpdated = (payload: any) => {
            if (!payload.roomId || payload.roomId === roomId) {
                setMessages(prev => prev.map(m => m.id === payload.id ? { ...m, text: payload.text, isEdited: payload.isEdited } : m));
            }
        };

        const handleMessageDeleted = (payload: any) => {
            if (payload.roomId && String(payload.roomId) !== String(roomId)) return;
            setMessages(prev => prev.map(msg => String(msg.id) === String(payload.id) ? { ...msg, isDeleted: true, text: "[Content Removed]", status: 'rejected' } : msg));
        };

        const handleMessageReaction = (payload: any) => {
            if (!payload.roomId || payload.roomId === roomId) {
                setMessages((prev) => prev.map(m => (String(m.id) === String(payload.messageId)) ? { ...m, reactions: payload.reactions } : m));
            }
        };

        // Server could not accept the message (not a moderation block - that arrives as status 'blocked').
        const handleMessageFailed = (payload: { tempId?: string | number; roomId?: string; retryable?: boolean; code?: string }) => {
            if (payload.roomId && String(payload.roomId) !== String(roomId)) return;
            if (payload.tempId === undefined || payload.tempId === null) return;
            clearSendTimer(payload.tempId);
            setMessages(prev => markFailed(prev, payload.tempId as string | number, payload.retryable !== false)
                .map(m => String(m.id) === String(payload.tempId) && m.status === 'failed' ? { ...m, failCode: payload.code } : m));
        };

        const handleMessageStatusUpdate = (payload: any) => {
            if (payload.roomId === roomId) {
                setMessages(prev => applyStatusUpdate(prev, user?.id, payload.status));
            }
        };

        // Mark as read once the chat becomes visible/focused again.
        const markReadIfVisible = () => {
            syncReadState(socketInstance, roomId, user.id, canReadNow());
        };
        window.addEventListener("focus", markReadIfVisible);
        document.addEventListener("visibilitychange", markReadIfVisible);

        socketInstance.on('presence:update', handlePresenceUpdate);
        socketInstance.on('typing:start', handleTypingStart);
        socketInstance.on('typing:stop', handleTypingStop);
        socketInstance.on("message", handleMessage);
        socketInstance.on("messageUpdated", handleMessageUpdated);
        socketInstance.on("messageDeleted", handleMessageDeleted);
        socketInstance.on("messageReaction", handleMessageReaction);
        socketInstance.on("messageStatusUpdate", handleMessageStatusUpdate);
        socketInstance.on("messageFailed", handleMessageFailed);

        return () => {
            window.removeEventListener("focus", markReadIfVisible);
            document.removeEventListener("visibilitychange", markReadIfVisible);
            socketInstance.off('presence:update', handlePresenceUpdate);
            socketInstance.off('typing:start', handleTypingStart);
            socketInstance.off('typing:stop', handleTypingStop);
            socketInstance.off("message", handleMessage);
            socketInstance.off("messageUpdated", handleMessageUpdated);
            socketInstance.off("messageDeleted", handleMessageDeleted);
            socketInstance.off("messageReaction", handleMessageReaction);
            socketInstance.off("messageStatusUpdate", handleMessageStatusUpdate);
            socketInstance.off("messageFailed", handleMessageFailed);
        };
    }, [socketInstance, isConnected, roomId, user?.id, otherUserId]);

    // Report visibility to the server and read what arrived while hidden. Re-runs when the widget
    // is minimized/maximized and whenever the socket (re)connects, so un-minimizing, a reconnect
    // and a hidden->visible tab all end up marking read once the chat is really on screen.
    useEffect(() => {
        if (!socketInstance || !isConnected || !roomId || !user?.id) return;
        syncReadState(socketInstance, roomId, user.id, canReadNow());
        const sock = socketInstance;
        const uid = user.id;
        return () => {
            // Chat unmounted / room switched: it is no longer on screen.
            syncReadState(sock, roomId, uid, false);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [suspended, socketInstance, isConnected, roomId, user?.id]);

    // 4. Hydrate Users
    useEffect(() => {
        const missing = Array.from(new Set(messages.map((m) => m.userId).filter((id): id is string => !!id))).filter(id => !(id in avatarByUserId));
        if (missing.length === 0) return;
        
        const hydrateUsers = async () => {
            const token = await getToken();
            missing.forEach(async (uid) => {
                try {
                    const u = await usersApi.getProfile(uid, token || undefined);
                    setAvatarByUserId((prev) => ({ ...prev, [uid]: u?.imageUrl || null }));
                    const safeName = publicDisplayName(u?.name, "");
                    if (safeName) setNameByUserId((prev) => ({ ...prev, [uid]: safeName }));
                } catch {
                    setAvatarByUserId((prev) => ({ ...prev, [uid]: null }));
                }
            });
        };
        hydrateUsers();
    }, [messages, avatarByUserId, getToken]);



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
        if (!socketInstance || !socketInstance.connected) {
            setMessages(prev => markFailed(prev, msg.id));
            return;
        }
        clearSendTimer(msg.id);
        sendTimersRef.current[String(msg.id)] = setTimeout(() => {
            delete sendTimersRef.current[String(msg.id)];
            setMessages(prev => markFailed(prev, msg.id));
        }, SEND_TIMEOUT_MS);
        socketInstance.emit("message", { text: msg.text, roomId, userId: user?.id, replyTo: msg.replyTo, status: "sent", tempId: msg.id });
    };

    // Resolves true once the socket is connected, nudging it to reconnect if it is not.
    const waitForConnection = () => new Promise<boolean>((resolve) => {
        if (!socketInstance) return resolve(false);
        if (socketInstance.connected) return resolve(true);
        const onConnect = () => { clearTimeout(timer); resolve(true); };
        const timer = setTimeout(() => { socketInstance.off("connect", onConnect); resolve(false); }, RECONNECT_WAIT_MS);
        socketInstance.once("connect", onConnect);
        socketInstance.connect();
    });

    const handleRetryMessage = async (id: string | number) => {
        const msg = messagesRef.current.find(m => String(m.id) === String(id));
        if (!msg || msg.status !== 'failed' || msg.retryable === false) return;
        // Flip to pending synchronously so a fast double tap can't send twice.
        const next = markPending(messagesRef.current, id).map(m => String(m.id) === String(id) ? { ...m, failCode: undefined } : m);
        messagesRef.current = next;
        setMessages(next);
        if (!(await waitForConnection())) {
            setMessages(prev => markFailed(prev, id));
            return;
        }
        // The room join normally follows the "connect" event; make sure we're in it to get the echo.
        socketInstance?.emit("joinRoom", roomId);
        emitMessage(msg);
    };

    // Back online (or restored after a refresh): send unsent messages automatically, oldest first.
    // The server handles one socket's messages in order and dedupes by tempId, so a message that
    // actually went through earlier is simply re-echoed instead of being stored twice -- but only
    // within the server's in-memory dedupe window, so older ones are left for a manual retry.
    // Sends are paced to stay under the server's per-user rate limit (10 per 10s).
    const flushTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
    useEffect(() => {
        if (!socketInstance || !isConnected || restoredRoom !== roomId || loadedRoom !== roomId || !user?.id) return;
        const now = Date.now();
        const queue = messagesRef.current
            .filter(m => m.userId === user.id && m.status === 'failed' && m.retryable !== false &&
                now - new Date(m.ts).getTime() < DEDUPE_WINDOW_MS)
            .sort((a, b) => new Date(a.ts).getTime() - new Date(b.ts).getTime());
        if (!queue.length) return;
        const ids = new Set(queue.map(m => String(m.id)));
        const next = messagesRef.current.map(m => ids.has(String(m.id)) ? { ...m, status: 'pending' as MessageStatus, failCode: undefined } : m);
        messagesRef.current = next;
        setMessages(next);
        socketInstance.emit("joinRoom", roomId);
        queue.forEach((m, i) => {
            if (i < FLUSH_BURST) { emitMessage(m); return; }
            flushTimersRef.current.push(setTimeout(() => emitMessage(m), (i - FLUSH_BURST + 1) * 1000));
        });
        return () => { flushTimersRef.current.forEach(clearTimeout); flushTimersRef.current = []; };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isConnected, socketInstance, restoredRoom, loadedRoom, roomId, user?.id]);

    const handleDiscardMessage = (id: string | number) => {
        clearSendTimer(id);
        setMessages(prev => discardFailed(prev, id));
    };

    // Actions
    const handleSendMessage = () => {
        const trimmed = inputValue.trim();
        if (!trimmed || !socketInstance) return;
        if (trimmed.length > MAX_MESSAGE_LENGTH) return;

        if (editingMessage) {
            socketInstance.emit("editMessage", { messageId: editingMessage.id, text: trimmed, roomId });
            setEditingMessage(null);
        } else {
            const optimisticId = Date.now();
            const optimisticMessage: ChatMessage & { content: string } = {
                id: optimisticId, text: trimmed, content: trimmed, roomId,
                userId: user?.id || "anon", senderId: user?.id || "anon", senderName: myName || "Me",
                ts: new Date().toISOString(), status: "pending",
                sender: { id: user?.id, name: myName || undefined, image: myAvatar || undefined },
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
        socketInstance.emit("typing", { isTyping: false, roomId, userName: myName || undefined });
    };

    const handleTyping = () => {
        socketInstance?.emit("typing", { isTyping: true, roomId, userName: myName || undefined });
    };

    const handleStopTyping = () => {
        socketInstance?.emit("typing", { isTyping: false, roomId, userName: myName || undefined });
    };

    return {
        state: {
            messages, isLoading, hasOlder, olderStatus, loadedRoom, inputValue, typingUsers, isOtherUserOnline,
            chatDetails, replyToMessage, editingMessage, otherUserName: publicDisplayName(otherParticipant?.user?.name, "") || undefined,
            showScrollButton, unreadNewMessages,
            effectiveChatName, otherUserAvatar, isPrivate, otherUserId,
            avatarByUserId, nameByUserId
        },
        refs: { messagesEndRef, scrollContainerRef, isUserAtBottomRef, prevMessagesLengthRef },
        actions: {
            setInputValue, setReplyToMessage, setEditingMessage,
            setShowScrollButton, setUnreadNewMessages,
            handleSendMessage, handleRetryMessage, handleDiscardMessage, handleTyping, handleStopTyping, handleLoadOlder,
            handleDelete: (id: string | number) => socketInstance?.emit("deleteMessage", { messageId: id, roomId }),
            handleReact: (id: string | number, emoji: string) => socketInstance?.emit("addReaction", { messageId: id, emoji, userId: user?.id, roomId }),
        }
    };
}
