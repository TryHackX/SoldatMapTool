/** How a soldier moves in the game, per tick of 1/60 s: a force is added to the speed, the body moves by that speed, then
 * the drag slows it. The numbers are those of OpenSoldat; recordings of real play on a server show the same ones. */
export const GRAVITY = 0.06, DRAG = 0.99;
/** Steering in the air, with or without the jets, and on ice. */
export const AIR = 0.03;
/** The game pushes a runner with 0.118 and slows him by 0.97, but only in the seven of ten ticks in which his feet touch
 * the ground. These two are the average of that and lead to the same top speed of 2.97. */
export const RUN = 0.092, GROUND_DRAG = 0.979;
/** A runner is lifted a little, which only shows on slopes: recorded players run up 45 degrees at about 1.5. */
export const RUN_LIFT = 0.036;
/** Thrust of the jets. A tick of thrust costs one unit of fuel, a tick without it brings one back. */
export const JET = 0.10, JET_REGAIN = 1;

export interface JumpKind {
  /** Ticks on the ground before the first push. */
  windup: number;
  /** Ticks with a push. */
  pushes: number;
  forward: number;
  up: number;
}
/** Up alone: about 85 units high. Up with a direction: about 17 units high, but far. */
export const HIGH_JUMP: JumpKind = { windup: 8, pushes: 6, forward: 0, up: 0.66 };
export const SIDE_JUMP: JumpKind = { windup: 3, pushes: 7, forward: 0.30, up: 0.25 };

/** The speed with which a bouncy polygon throws a soldier back. */
export function reboundImpulse(vx: number, vy: number, coefficient: number) {
  return Math.hypot(vx, vy) * Math.max(0, coefficient);
}
