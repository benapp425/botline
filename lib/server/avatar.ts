import sharp from "sharp";
import { AVATAR_SIZES, LIMITS, type AvatarSize } from "../contract";
import { HttpError } from "../http-error";

export type AvatarSet = Record<AvatarSize, Buffer>;

export async function processAvatar(input: Buffer): Promise<AvatarSet> {
  if (input.length === 0 || input.length > LIMITS.avatarBytes) {
    throw new HttpError(
      400,
      "validation",
      "Profile picture must be PNG, JPEG, or WebP and at most 2 MB.",
    );
  }
  let format: string | undefined;
  try {
    format = (await sharp(input, { failOn: "error" }).metadata()).format;
  } catch {
    throw new HttpError(
      400,
      "validation",
      "Profile picture must be PNG, JPEG, or WebP and at most 2 MB.",
    );
  }
  if (!format || !["png", "jpeg", "webp"].includes(format)) {
    throw new HttpError(
      400,
      "validation",
      "Profile picture must be PNG, JPEG, or WebP and at most 2 MB.",
    );
  }
  const out = {} as AvatarSet;
  for (const size of AVATAR_SIZES) {
    out[size] = await sharp(input)
      .rotate()
      .resize(size, size, { fit: "cover", position: "centre" })
      .webp({ quality: 82 })
      .toBuffer();
  }
  return out;
}

export function avatarColumn(size: number): AvatarSize {
  if (size === 32 || size === 40 || size === 64 || size === 128 || size === 512) return size;
  throw new HttpError(400, "validation", "Avatar size must be 32, 40, 64, 128, or 512.");
}
