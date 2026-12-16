import sharp from "sharp";
import { AVATAR_SIZES, LIMITS, type AvatarSize } from "../contract";
import { HttpError } from "../http-error";

export type AvatarSet = Record<AvatarSize, Buffer>;

/** A 2 MB file can still declare a huge canvas. Refuse more than 64 megapixels before decoding. */
export const AVATAR_MAX_PIXELS = 8192 * 8192;

const INVALID = "Profile picture must be PNG, JPEG, or WebP and at most 2 MB.";

export async function processAvatar(input: Buffer): Promise<AvatarSet> {
  if (input.length > LIMITS.avatarBytes) throw new HttpError(413, "payload_too_large", INVALID);
  if (input.length === 0) throw new HttpError(400, "validation", INVALID);
  const options = { failOn: "error" as const, limitInputPixels: AVATAR_MAX_PIXELS };
  let format: string | undefined;
  try {
    const meta = await sharp(input, options).metadata();
    format = meta.format;
    if (!meta.width || !meta.height || meta.width * meta.height > AVATAR_MAX_PIXELS) format = undefined;
  } catch {
    throw new HttpError(400, "validation", INVALID);
  }
  if (!format || !["png", "jpeg", "webp"].includes(format)) {
    throw new HttpError(400, "validation", INVALID);
  }
  const out = {} as AvatarSet;
  try {
    for (const size of AVATAR_SIZES) {
      out[size] = await sharp(input, options)
        .rotate()
        .resize(size, size, { fit: "cover", position: "centre" })
        .webp({ quality: 82 })
        .toBuffer();
    }
  } catch {
    throw new HttpError(400, "validation", INVALID);
  }
  return out;
}

export function avatarColumn(size: number): AvatarSize {
  if (size === 32 || size === 40 || size === 64 || size === 128 || size === 512) return size;
  throw new HttpError(400, "validation", "Avatar size must be 32, 40, 64, 128, or 512.");
}
