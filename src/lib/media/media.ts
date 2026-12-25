import { prisma } from "../prisma";
import { AppError } from "../../middleware/errorHandler";

/** Photos we accept, by MIME type. */
export const MEDIA_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export type MediaType = (typeof MEDIA_TYPES)[number];

/** Largest decoded upload. The app resizes before sending, so this is generous. */
export const MAX_MEDIA_BYTES = 1_500_000;

/** Uploads one member may make in a day: plenty for covers and a profile photo. */
export const DAILY_MEDIA_LIMIT = 40;

/** How a stored photo is referenced in other records (plan covers, avatars). */
export const MEDIA_SCHEME = "media://";

export function mediaRef(id: string): string {
  return `${MEDIA_SCHEME}${id}`;
}

/** The id in a media:// reference, or null when it is not one. */
export function mediaIdOf(ref: string | null | undefined): string | null {
  if (!ref?.startsWith(MEDIA_SCHEME)) return null;
  const id = ref.slice(MEDIA_SCHEME.length);
  return /^[a-z0-9]{10,40}$/.test(id) ? id : null;
}

/** Checks the bytes really are the image type claimed (magic numbers). */
export function sniffMatches(mime: MediaType, bytes: Buffer): boolean {
  if (mime === "image/jpeg") return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (mime === "image/png") return bytes.length > 8 && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  return bytes.length > 12 && bytes.subarray(0, 4).toString("ascii") === "RIFF" && bytes.subarray(8, 12).toString("ascii") === "WEBP";
}

export async function storeMedia(ownerId: string, mime: MediaType, base64: string, now = new Date()): Promise<string> {
  const bytes = Buffer.from(base64, "base64");
  if (bytes.length === 0) throw new AppError("That photo is empty.", 400);
  if (bytes.length > MAX_MEDIA_BYTES) throw new AppError("That photo is too large. Pick a smaller one.", 413);
  if (!sniffMatches(mime, bytes)) throw new AppError("That file isn’t a photo we can use.", 400);
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const today = await prisma.media.count({ where: { ownerId, createdAt: { gte: since } } });
  if (today >= DAILY_MEDIA_LIMIT) throw new AppError("You’ve uploaded a lot today. Try again tomorrow.", 429);
  const row = await prisma.media.create({ data: { ownerId, mime, data: bytes }, select: { id: true } });
  return mediaRef(row.id);
}

/** True when `ref` is a photo this member uploaded. */
export async function ownsMedia(ownerId: string, ref: string): Promise<boolean> {
  const id = mediaIdOf(ref);
  if (!id) return false;
  return (await prisma.media.count({ where: { id, ownerId } })) > 0;
}
