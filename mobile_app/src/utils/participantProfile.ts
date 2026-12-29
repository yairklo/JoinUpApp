/** Guest seats have no account; the server keys them as `guest:<seat id>`. */
export function isGuestParticipant(id: string): boolean {
    return id.startsWith('guest:');
}

/** Profile route for a roster entry, or null for a guest, who has no profile to open. */
export function participantProfileHref(id: string): `/user/${string}` | null {
    return isGuestParticipant(id) ? null : `/user/${id}`;
}
