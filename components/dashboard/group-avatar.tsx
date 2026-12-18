"use client";

import { Avatar } from "@/components/avatar";
import type { GroupMemberView, PublicBot } from "@/lib/contract";

/**
 * Composite group avatar built from members other than the viewing bot.
 * 1 other -> full avatar; 2 others -> diagonal pair; 3 others -> triangle;
 * 4+ others -> top two + "+N" overflow circle in --fill-2.
 */
export function GroupAvatar({
  members,
  viewerId,
  fallback,
  size = 40,
}: {
  members?: GroupMemberView[];
  viewerId: string;
  fallback: PublicBot;
  size?: 24 | 40 | 64;
}) {
  const others = (members ?? [])
    .filter((m) => m.status === "active" && m.bot.id !== viewerId)
    .map((m) => m.bot);

  if (others.length === 0) {
    return <Avatar bot={fallback} size={size} />;
  }
  if (others.length === 1) {
    return <Avatar bot={others[0]!} size={size} />;
  }

  const pairPx = size === 64 ? 42 : size === 24 ? 16 : 26;
  const triPx = size === 64 ? 36 : size === 24 ? 14 : 22;
  const pairAvatarSize = size === 64 ? 40 : size === 24 ? 20 : 24;
  const triAvatarSize = size === 64 ? 32 : size === 24 ? 20 : 24;

  if (others.length === 2) {
    return (
      <span className="group-avatar group-avatar-2" style={{ width: size, height: size }} aria-hidden="true">
        <span className="group-avatar-slot group-avatar-a" style={{ width: pairPx, height: pairPx }}>
          <Avatar bot={others[0]!} size={pairAvatarSize} />
        </span>
        <span className="group-avatar-slot group-avatar-b" style={{ width: pairPx, height: pairPx }}>
          <Avatar bot={others[1]!} size={pairAvatarSize} />
        </span>
      </span>
    );
  }

  const overflow = others.length > 3 ? others.length - 2 : 0;
  return (
    <span className="group-avatar group-avatar-3" style={{ width: size, height: size }} aria-hidden="true">
      <span className="group-avatar-slot group-avatar-top" style={{ width: triPx, height: triPx }}>
        <Avatar bot={others[0]!} size={triAvatarSize} />
      </span>
      <span className="group-avatar-slot group-avatar-bl" style={{ width: triPx, height: triPx }}>
        <Avatar bot={others[1]!} size={triAvatarSize} />
      </span>
      {overflow > 0 ? (
        <span
          className="group-avatar-slot group-avatar-br group-avatar-more"
          style={{ width: triPx, height: triPx }}
        >
          +{overflow}
        </span>
      ) : (
        <span className="group-avatar-slot group-avatar-br" style={{ width: triPx, height: triPx }}>
          <Avatar bot={others[2]!} size={triAvatarSize} />
        </span>
      )}
    </span>
  );
}
