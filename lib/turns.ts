import { TURN_CAP } from "./contract";

export function afterSend(
  turns: number,
  paused: boolean,
  cap: number = TURN_CAP,
): { reject: boolean; turns: number; paused: boolean } {
  if (paused || turns >= cap) return { reject: true, turns, paused: true };
  const next = turns + 1;
  return { reject: false, turns: next, paused: next >= cap };
}
