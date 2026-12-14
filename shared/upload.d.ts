export const MAX_IMAGE_FILE_SIZE: number;
export const MIME_EXTENSIONS: Record<string, string>;
export const ACCEPTED_IMAGE_TYPES: string[];

export const MAX_FIELD_PHOTOS: number;
export const MAX_PENDING_PHOTOS_PER_USER_PER_FIELD: number;
export const MAX_PENDING_PHOTOS_PER_USER: number;
export const MAX_PHOTO_UPLOADS_PER_DAY: number;
export const IMAGE_RESIZE_MAX_EDGE: number;
export const IMAGE_RESIZE_JPEG_QUALITY: number;

export type FieldPhotoReportReason = 'PEOPLE' | 'INAPPROPRIATE' | 'WRONG_PLACE' | 'OTHER';
export const FIELD_PHOTO_REPORT_REASONS: FieldPhotoReportReason[];

export type FieldPhotoLimitReason = 'FIELD_FULL' | 'PENDING_PER_FIELD' | 'PENDING_TOTAL' | 'DAILY';
export const FIELD_PHOTO_LIMIT_REASONS: FieldPhotoLimitReason[];

export interface FieldPhotoAllowanceInput {
    isAdmin?: boolean;
    approvedCountForField: number;
    userPendingForField: number;
    userPendingTotal: number;
    userUploadsLast24h: number;
    /** How many photos the user is trying to add. Defaults to 1. */
    requested?: number;
}

export interface FieldPhotoAllowance {
    /** `requested` trimmed to the slots left. */
    allowed: number;
    /** Slots left for this user on this field right now. */
    remaining: number;
    /** The limit that trimmed the request, or null when all of it fits. */
    reason: FieldPhotoLimitReason | null;
}

export function computeFieldPhotoAllowance(input: FieldPhotoAllowanceInput): FieldPhotoAllowance;

/** Substring identifying the stock placeholder photo field creation fills in. */
export const FIELD_PLACEHOLDER_IMAGE_MARKER: string;
/** The field's real cover, or null for missing / blank / the stock placeholder. */
export function realFieldCover(image: string | null | undefined): string | null;

export type FieldPhotoFileError = 'TYPE' | 'SIZE' | 'RESOLUTION';
export function validateFieldPhotoFile(file: { mimetype?: string | null; size?: number | null }): FieldPhotoFileError | null;

export function computeResizedDimensions(
    width: number,
    height: number,
    maxEdge?: number,
): { width: number; height: number; resized: boolean };

export interface FieldPhotoBatchPlan {
    /** Indexes to upload. */
    accepted: number[];
    /** Indexes with an unsupported type; they do not consume a slot. Size is checked after the resize. */
    invalid: { index: number; error: FieldPhotoFileError }[];
    /** Valid files beyond the slots left. */
    skipped: number[];
}
export function planFieldPhotoBatch(
    files: { mimetype?: string | null; size?: number | null }[],
    remaining: number,
): FieldPhotoBatchPlan;

export type FieldPhotoErrorKind =
    | FieldPhotoLimitReason
    | FieldPhotoFileError
    | 'NETWORK'
    | 'AUTH'
    | 'BLOCKED'
    | 'RATE'
    | 'UNKNOWN';
export function fieldPhotoErrorKind(err: { status?: number; code?: string } | null | undefined): FieldPhotoErrorKind;
