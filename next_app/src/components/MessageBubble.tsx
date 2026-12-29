"use client";

import { useState } from "react";
import ConfirmDialog from "@/components/ConfirmDialog";
import {
    Box,
    Paper,
    Typography,
    Avatar,
    IconButton,
    Menu,
    MenuItem,
    Stack,
    ListItemIcon,
    ListItemText
} from "@mui/material";
import SmartToyIcon from "@mui/icons-material/SmartToy";
import ReplyIcon from "@mui/icons-material/Reply";
import AddReactionIcon from "@mui/icons-material/AddReaction";
import DoneIcon from "@mui/icons-material/Done";
import { messageTickKind } from "@joinup/shared/chatSend";
import ErrorOutlineIcon from "@mui/icons-material/ErrorOutline";
import DoneAllIcon from "@mui/icons-material/DoneAll";
import MoreVertIcon from "@mui/icons-material/MoreVert";
import EditIcon from "@mui/icons-material/Edit";
import DeleteIcon from "@mui/icons-material/Delete";
import FlagIcon from "@mui/icons-material/Flag";
import BlockIcon from "@mui/icons-material/Block";

import { ChatMessage } from "./types";
import { MAX_MESSAGE_LENGTH } from "@/hooks/useChatLogic";

interface MessageBubbleProps {
    message: ChatMessage;
    isMine: boolean;
    isRTL: boolean;
    onReply: (message: ChatMessage) => void;
    onReact: (messageId: string | number, emoji: string) => void;
    onEdit: (message: ChatMessage) => void;
    onDelete: (messageId: string | number) => void;
    avatarUrl?: string | null;
    displayName: string;
    timeStr: string;
    showAvatar: boolean;
    showName: boolean;
    isFirstInGroup: boolean;
    isLastInGroup: boolean;
    currentUserId?: string | null;
    nameByUserId?: Record<string, string | null>;
    onReport?: (message: ChatMessage) => void;
    onBlock?: (message: ChatMessage) => void;
    onOpenProfile?: (userId: string) => void;
    onRetry?: (messageId: string | number) => void;
    onDiscard?: (messageId: string | number) => void;
}

const COMMON_REACTIONS = ["👍", "❤️", "😂", "😮", "😢", "🙏"];

function failureText(code: string | undefined, isRTL: boolean): string {
    switch (code) {
        case "MESSAGE_TOO_LONG":
            return isRTL ? `ההודעה ארוכה מדי (עד ${MAX_MESSAGE_LENGTH} תווים)` : `Message is too long (up to ${MAX_MESSAGE_LENGTH} characters)`;
        case "RATE_LIMITED":
            return isRTL ? "שולחים מהר מדי, נסו שוב בעוד רגע" : "You're sending too fast, try again in a moment";
        default:
            return isRTL ? "ההודעה לא נשלחה" : "Message not sent";
    }
}

export default function MessageBubble({
    message, isMine, isRTL, onReply, onReact, onEdit, onDelete, avatarUrl, displayName, timeStr,
    showAvatar, showName, isFirstInGroup, isLastInGroup, currentUserId, nameByUserId, onReport, onBlock, onOpenProfile, onRetry, onDiscard
}: MessageBubbleProps) {

    const [hover, setHover] = useState(false);
    const [anchorEl, setAnchorEl] = useState<null | HTMLElement>(null);
    const [menuAnchorEl, setMenuAnchorEl] = useState<null | HTMLElement>(null);

    const handleReactionClick = (event: React.MouseEvent<HTMLElement>) => setAnchorEl(event.currentTarget);
    const handleClose = () => setAnchorEl(null);
    const handleSelectEmoji = (emoji: string) => { onReact(message.id, emoji); handleClose(); };

    const handleMenuOpen = (event: React.MouseEvent<HTMLElement>) => setMenuAnchorEl(event.currentTarget);
    const handleMenuClose = () => setMenuAnchorEl(null);

    const handleEdit = () => {
        onEdit(message);
        handleMenuClose();
    };

    const senderId = message.userId || message.senderId || message.sender?.id;
    const canOpenProfile = !isMine && !!senderId && !!onOpenProfile;
    const openProfile = () => {
        if (canOpenProfile) onOpenProfile!(String(senderId));
    };

    const handleReport = () => {
        handleMenuClose();
        onReport?.(message);
    };

    const handleBlock = () => {
        handleMenuClose();
        onBlock?.(message);
    };

    const [confirmDelete, setConfirmDelete] = useState(false);
    const handleDelete = () => {
        handleMenuClose();
        setConfirmDelete(true);
    };

    const quoteBorderSide = isRTL ? "borderRight" : "borderLeft";
    const radiusTop = isFirstInGroup ? 2 : 0.5;
    const sharpCorner = isLastInGroup ? 0 : 0.5;

    const renderStatusIcon = () => {
        if (!isMine || message.isDeleted) return null;
        const iconSize = { fontSize: 14 };
        // Same mapping as mobile (shared messageTickKind). Light blues stay legible on the green bubble.
        switch (messageTickKind(message.status || "sent")) {
            case "error": return <ErrorOutlineIcon sx={{ ...iconSize, color: "#fecaca" }} />;
            // Full white for sent/delivered and a saturated cyan for read, so the two states stay
            // distinguishable on the green bubble in both light and dark themes.
            case "read": return <DoneAllIcon sx={{ ...iconSize, color: "#00e5ff", filter: "drop-shadow(0 0 1px rgba(0,0,0,0.55))" }} />;
            case "single": return <DoneIcon sx={{ ...iconSize, color: "#ffffff" }} />;
            case "double": return <DoneAllIcon sx={{ ...iconSize, color: "#ffffff" }} />;
            default: return null;
        }
    };

    return (
        <Box
            data-testid="message-bubble"
            data-message-status={message.status || "sent"}
            onMouseEnter={() => setHover(true)}
            onMouseLeave={() => setHover(false)}
            sx={{
                display: "flex",
                flexDirection: isMine ? "row-reverse" : "row",
                alignItems: "flex-end",
                gap: 1,
                maxWidth: "100%",
                alignSelf: isMine ? "flex-end" : "flex-start",
                position: "relative",
                mb: isLastInGroup ? 2 : 0.5
            }}
        >
            <Box sx={{ width: 32, display: "flex", alignItems: "flex-end" }}>
                {showAvatar && (
                    <Avatar
                        src={avatarUrl || undefined}
                        alt={displayName}
                        onClick={canOpenProfile ? openProfile : undefined}
                        sx={{ width: 32, height: 32, bgcolor: isMine ? "primary.dark" : "secondary.main", cursor: canOpenProfile ? "pointer" : "default" }}
                    >
                        {!avatarUrl && <SmartToyIcon fontSize="small" />}
                    </Avatar>
                )}
            </Box>

            <Box sx={{ display: "flex", flexDirection: "column", alignItems: isMine ? "flex-end" : "flex-start", maxWidth: "70%" }}>
                {showName && (
                    <Typography variant="caption" sx={{ ml: 1, mr: 1, color: "text.secondary", fontSize: "0.7rem", mb: 0.2 }}>
                        <Box
                            component="span"
                            onClick={canOpenProfile ? openProfile : undefined}
                            role={canOpenProfile ? "link" : undefined}
                            sx={canOpenProfile ? { cursor: "pointer", fontWeight: 700, color: "primary.main", "&:hover": { textDecoration: "underline" } } : undefined}
                        >
                            {displayName}
                        </Box>
                        {" • "}{timeStr}
                    </Typography>
                )}

                <Paper
                    elevation={isLastInGroup ? 1 : 0}
                    variant={isLastInGroup ? "elevation" : "outlined"}
                    sx={{
                        p: 1.5,
                        bgcolor: message.isDeleted
                            ? (isMine ? "primary.light" : "action.hover")
                            : (isMine ? "primary.main" : "background.paper"),
                        color: message.isDeleted
                            ? "text.disabled"
                            : (isMine ? "primary.contrastText" : "text.primary"),
                        position: "relative",
                        minWidth: "120px",
                        borderRadius: 2,
                        borderTopRightRadius: isMine ? radiusTop : 2,
                        borderTopLeftRadius: isMine ? 2 : radiusTop,
                        borderBottomRightRadius: isMine ? (isRTL ? 2 : sharpCorner) : (isRTL ? sharpCorner : 2),
                        borderBottomLeftRadius: isMine ? (isRTL ? sharpCorner : 2) : (isRTL ? 2 : sharpCorner),
                        fontStyle: message.isDeleted ? "italic" : "normal"
                    }}
                >
                    {message.isDeleted ? (
                        <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                            <BlockIcon fontSize="small" sx={{ fontSize: 16 }} />
                            <Typography variant="body2">{isRTL ? "הודעה זו נמחקה" : "This message was deleted"}</Typography>
                        </Box>
                    ) : (
                        <>
                            {message.replyTo && (
                                <Box
                                    sx={{
                                        bgcolor: isMine ? "rgba(0, 0, 0, 0.2)" : "action.hover",
                                        p: 1, mb: 1, borderRadius: 1, [quoteBorderSide]: "4px solid",
                                        borderColor: isMine ? "rgba(255,255,255,0.7)" : "primary.main",
                                        fontSize: "0.85rem"
                                    }}
                                >
                                    <Typography variant="caption" fontWeight="bold" display="block" sx={{ color: isMine ? "inherit" : "primary.main" }}>
                                        {message.replyTo.senderName && message.replyTo.senderName !== "User"
                                            ? message.replyTo.senderName
                                            : (nameByUserId && message.replyTo.userId ? (nameByUserId[message.replyTo.userId] || "User") : "User")}
                                    </Typography>
                                    <Typography variant="caption" noWrap sx={{ display: "block", maxWidth: 150, opacity: 0.9 }}>
                                        {message.replyTo.text}
                                    </Typography>
                                </Box>
                            )}

                            <Typography
                                variant="body2"
                                dir="auto"
                                sx={{
                                    textAlign: isRTL ? "right" : "left",
                                    lineHeight: 1.4,
                                    maxWidth: "100%",
                                    overflowWrap: "anywhere",
                                    wordBreak: "break-word"
                                }}
                            >
                                {message.text}
                            </Typography>

                            {message.isEdited && (
                                <Typography component="span" variant="caption" sx={{ fontSize: "0.65rem", opacity: 0.7, ml: 1 }}>
                                    {isRTL ? "(נערך)" : "(edited)"}
                                </Typography>
                            )}
                        </>
                    )}

                    {!message.isDeleted && message.status !== 'blocked' && (
                        <Box sx={{ display: "flex", alignItems: "center", justifyContent: "flex-end", mt: 0.5, gap: 0.5, opacity: 0.8 }}>
                            {renderStatusIcon()}
                        </Box>
                    )}

                    {!message.isDeleted && message.reactions && Object.keys(message.reactions).length > 0 && (
                        <Box sx={{
                            position: "absolute", bottom: -12,
                            [isMine ? (isRTL ? "left" : "right") : (isRTL ? "right" : "left")]: 0,
                            display: "flex", gap: 0.5, bgcolor: "background.paper", boxShadow: 1, borderRadius: 10, px: 0.5, py: 0.2, zIndex: 10
                        }}>
                            {Object.values(message.reactions).map((r, idx) => {
                                const iReacted = currentUserId ? r.userIds.includes(currentUserId) : false;
                                return (
                                    <Box key={idx} onClick={(e) => { e.stopPropagation(); onReact(message.id, r.emoji); }}
                                        sx={{ cursor: "pointer", fontSize: "0.85rem", color: "text.primary", px: 0.5, borderRadius: 2.5, bgcolor: iReacted ? "action.selected" : "transparent", "&:hover": { bgcolor: "action.hover" } }}
                                    >
                                        {r.emoji} {r.count > 1 ? <span style={{ fontSize: '0.7em', fontWeight: 'bold' }}>{r.count}</span> : ""}
                                    </Box>
                                );
                            })}
                        </Box>
                    )}
                </Paper>
                {isMine && message.status === 'blocked' && (
                    <Typography data-testid="message-blocked" variant="caption" sx={{ color: "error.main", mt: 0.5, px: 1, alignSelf: isRTL ? "flex-end" : "flex-start", width: "100%", textAlign: isRTL ? "right" : "left" }}>
                            {isRTL ? "ההודעה נחסמה על ידי הסינון האוטומטי ולא נשלחה" : "Message was blocked by the automatic filter and was not sent."}
                    </Typography>
                )}
                {isMine && message.status === 'failed' && (
                    <Box sx={{ display: "flex", alignItems: "center", gap: 1, mt: 0.5, px: 1, width: "100%", justifyContent: "flex-start", direction: isRTL ? "rtl" : "ltr" }}>
                        <Typography variant="caption" sx={{ color: "error.main" }}>{failureText(message.failCode, isRTL)}</Typography>
                        {message.retryable !== false && onRetry && (
                            <Typography component="button" variant="caption" onClick={() => onRetry(message.id)}
                                sx={{ color: "primary.main", fontWeight: "bold", cursor: "pointer", background: "none", border: 0, p: 0 }}>
                                {isRTL ? "נסו שוב" : "Retry"}
                            </Typography>
                        )}
                        {onDiscard && (
                            <Typography component="button" variant="caption" onClick={() => onDiscard(message.id)}
                                sx={{ color: "text.secondary", cursor: "pointer", background: "none", border: 0, p: 0 }}>
                                {isRTL ? "מחק" : "Delete"}
                            </Typography>
                        )}
                    </Box>
                )}
            </Box>

            {!message.isDeleted && message.status !== 'blocked' && message.status !== 'failed' && message.status !== 'pending' && (
                <Stack direction={isRTL ? "row-reverse" : "row"} spacing={0} sx={{ opacity: hover || menuAnchorEl ? 1 : 0, transition: "opacity 0.2s", alignSelf: "center" }}>
                    <IconButton size="small" aria-label={isRTL ? "הגב" : "Reply"} onClick={() => onReply(message)}><ReplyIcon fontSize="small" /></IconButton>
                    <IconButton size="small" aria-label={isRTL ? "הוסף תגובה" : "Add reaction"} onClick={handleReactionClick}><AddReactionIcon fontSize="small" /></IconButton>
                    {(isMine || onReport || onBlock) && (
                        <IconButton size="small" aria-label={isRTL ? "פעולות נוספות" : "More actions"} onClick={handleMenuOpen} data-testid="message-actions"><MoreVertIcon fontSize="small" /></IconButton>
                    )}
                </Stack>
            )}

            <Menu
                anchorEl={anchorEl}
                open={Boolean(anchorEl)}
                onClose={handleClose}
                anchorOrigin={{ vertical: 'top', horizontal: 'center' }}
                transformOrigin={{ vertical: 'bottom', horizontal: 'center' }}
                sx={{ zIndex: 2101 }}
            >
                <Box sx={{ p: 1, display: "flex", gap: 1 }}>
                    {COMMON_REACTIONS.map(emoji => (
                        <IconButton key={emoji} aria-label={isRTL ? `הגב ב-${emoji}` : `React with ${emoji}`} onClick={() => handleSelectEmoji(emoji)} size="small">{emoji}</IconButton>
                    ))}
                </Box>
            </Menu>

            <ConfirmDialog
                open={confirmDelete}
                title="למחוק את ההודעה?"
                message="ההודעה תימחק לכל המשתתפים בצ'אט."
                confirmLabel="מחיקה"
                destructive
                zIndex={2102}
                onConfirm={() => { setConfirmDelete(false); onDelete(message.id); }}
                onClose={() => setConfirmDelete(false)}
            />

            <Menu
                anchorEl={menuAnchorEl}
                open={Boolean(menuAnchorEl)}
                onClose={handleMenuClose}
                sx={{ zIndex: 2101 }} // Ensure it's above FloatingChat (2000)
            >
                {isMine ? [
                    <MenuItem key="edit" onClick={handleEdit} data-testid="edit-message">
                        <ListItemIcon><EditIcon fontSize="small" /></ListItemIcon>
                        <ListItemText>{isRTL ? "ערוך" : "Edit"}</ListItemText>
                    </MenuItem>,
                    <MenuItem key="delete" onClick={handleDelete} data-testid="delete-message">
                        <ListItemIcon><DeleteIcon fontSize="small" color="error" /></ListItemIcon>
                        <ListItemText sx={{ color: "error.main" }}>{isRTL ? "מחק" : "Delete"}</ListItemText>
                    </MenuItem>
                ] : [
                    <MenuItem key="report" onClick={handleReport} data-testid="report-message">
                        <ListItemIcon><FlagIcon fontSize="small" color="error" /></ListItemIcon>
                        <ListItemText sx={{ color: "error.main" }}>{isRTL ? "דווח על הודעה פוגענית" : "Report message"}</ListItemText>
                    </MenuItem>,
                    ...(onBlock ? [
                        <MenuItem key="block" onClick={handleBlock}>
                            <ListItemIcon><BlockIcon fontSize="small" color="error" /></ListItemIcon>
                            <ListItemText sx={{ color: "error.main" }}>{isRTL ? "חסימת משתמש" : "Block user"}</ListItemText>
                        </MenuItem>,
                    ] : []),
                ]}
            </Menu>
        </Box>
    );
}