import { ROAD, STATION } from "./layout.ts";

/**
 * Floor plan of an elevated station's inside, in station-local space (origin
 * on the centreline at ground level, +x along the line, +z to the right).
 * One place for every measurement, shared by the model (stationModel.ts,
 * concourseModel.ts) and by the passenger on foot (walk pads and gates), so
 * what is drawn and what can be walked on never drift apart.
 *
 * A generic layout, not a survey of any real station:
 *
 *   street stairs at the four corners → concourse (ticket office in the
 *   west hall) → security check → entry gates → paid area → escalators up to each platform;
 *   back down → exit gates → east hall (used-ticket box) → stairs → street.
 *
 * Free of three.js so the HUD and the tests can import it.
 */

export interface PlanDims {
  rail: number;
  platformLength: number;
  platformHeight: number;
  trackCentres: number;
}

/** Fixed interior measurements (metres). `z` values are distances from the centreline; both sides mirror. */
export const CONCOURSE = {
  floorSlab: 0.6,
  roofSlab: 0.5,
  /** Inner face of the long side walls, in from the concourse edge. */
  sideWall: 0.45,
  endWall: 0.4,
  /** Street doorways in the end walls. */
  door: { z0: 13.75, z1: 16.25, height: 2.3 },
  /** Paid area: a railed island between the two halls. */
  island: { x0: -8, x1: 16, z: 12.5 },
  /** Fare-gate lanes (centres across the hall) on the island's west (entry) and east (exit) faces. */
  gate: { lanes: [-2.25, -0.75, 0.75, 2.25], pitch: 1.5, cabinetWidth: 0.35, cabinetLength: 1.3, cabinetHeight: 1.0 },
  /**
   * Security check in front of the entry gates. Bags go on the X-ray belt on
   * the -z side and ride through the machine, past the operator's monitor, to
   * the railed area before the gates. Passengers take either lane through a
   * door-frame detector: men's (open) or women's (a green enclosure). Staff
   * scan them there, and a barrier at the lane's end lets them on to their bag.
   */
  security: {
    frameX: -13,
    frameHalf: 0.6,
    frameHeight: 2.2,
    barrierX: -10.6,
    penHalf: 3.6,
    lanes: [
      { id: "men", z0: -1, z1: 1, frameZ: 0, spot: { x: -11.5, z: -0.3 }, guard: { x: -11.5, z: 0.65 } },
      { id: "women", z0: 1, z1: 3.6, frameZ: 2.3, spot: { x: -11.75, z: 1.95 }, guard: { x: -11.75, z: 3.1 } },
    ],
    /** The women's enclosure: curtains on all sides, with a doorway in line with the detector and one opposite. */
    enclosure: { x0: -12.5, x1: -11, height: 2.2 },
    belt: { x0: -15.6, x1: -9.2, z0: -3.5, z1: -2.7, top: 0.75, speed: 0.6, midLeg: -11.6 },
    machine: { x0: -13.7, x1: -12.3, z0: -3.7, z1: -2.5, height: 1.75, tunnel: 0.5 },
    /** Where a bag is put down and where it stops, along the belt. */
    bagFrom: -14.8,
    bagTo: -9.6,
    /** The operator stands in the rails between the machine and the men's lane, with the monitor on a desk. */
    operator: { x: -11.4, z: -1.5 },
    desk: { x0: -12.5, x1: -11.2, z0: -2.45, z1: -1.95, height: 0.8 },
    monitor: { x: -12, z: -2.2, width: 0.62, height: 0.42, stand: 0.14 },
  },
  /** A guard standing past the exit gates, facing those coming through. */
  exitGuard: { x: 17.6, z: 4.2 },
  /** Ticket office in the west hall; its windows face west. */
  office: { x0: -24.4, x1: -18.6, halfZ: 4.4, windows: [-2.2, 2.2], windowHalf: 0.9, shelf: 0.32 },
  /** Used-ticket box in the east hall, just past the exit gates. */
  ticketBox: { x: 18.6, z: -5, half: 0.3, height: 1.1 },
  /** Escalator bank beside each platform: up nearer the track, down outside it. */
  escalator: { xBottom: -3, angle: Math.PI / 6, up: [9.85, 10.95], down: [11.05, 12.15], stepWidth: 0.8, speed: 0.9, stepRise: 0.2 },
  /** Landing at platform level where the escalators arrive. */
  landing: { length: 4.1, z1: 12.35 },
  /** Street stairs: a short landing outside each doorway, then one flight at about 32 degrees. */
  stairs: { landing: 1.0, runPerRise: 1.6, z0: 13.8, z1: 16.2, riser: 0.17 },
  /** People standing about in the two halls: [x, z, facing (radians, 0 = +z)]. They are furniture to the walker. */
  bystanders: [
    [-29.5, -8.5, 0.9],
    [-28.7, -7.9, -2.2],
    [-13.5, 9.5, 2.6],
    [-12, -11, 0.4],
    [22, 8.5, -1.9],
    [27.5, -10.5, 2.4],
    [26.7, -9.9, -0.7],
  ],
} as const;

export interface ConcoursePlan {
  /** Concourse floor, roof-slab underside, platform top and footpath heights. */
  floorY: number;
  ceilY: number;
  platformY: number;
  streetY: number;
  halfLength: number;
  halfWidth: number;
  /** Platform edge and outer screen (distance from the centreline). */
  platformEdge: number;
  platformOuter: number;
  platformHalfLength: number;
  escalator: { x0: number; x1: number; rise: number; run: number };
  /** Opening in the concourse roof over each escalator bank. */
  roofOpening: { x0: number; x1: number; z0: number; z1: number };
  landing: { x0: number; x1: number; z0: number; z1: number };
  /** Gap in the platform's outer glass screen, onto the landing. */
  screenGap: { x0: number; x1: number };
  /** Street stairs: the flight runs from |x| = top (concourse floor) out to |x| = bottom (footpath). */
  stairs: { top: number; bottom: number; steps: number };
}

export function concoursePlan(d: PlanDims): ConcoursePlan {
  const base = d.rail - STATION.concourseBelowRail;
  const floorY = base + CONCOURSE.floorSlab;
  const ceilY = base + STATION.concourseHeight - CONCOURSE.roofSlab;
  const platformY = d.rail + d.platformHeight;
  const streetY = ROAD.kerb;
  const halfLength = STATION.concourseLength / 2;
  const platformEdge = d.trackCentres / 2 + 1.52;
  const platformOuter = platformEdge + 4.3;
  const rise = platformY - floorY;
  const run = rise / Math.tan(CONCOURSE.escalator.angle);
  const ex0 = CONCOURSE.escalator.xBottom;
  const ex1 = ex0 + run;
  // The escalator needs headroom from a metre in until it is through the roof slab.
  const through = (ceilY + CONCOURSE.roofSlab - floorY) / Math.tan(CONCOURSE.escalator.angle);
  const stairTop = halfLength + CONCOURSE.endWall + CONCOURSE.stairs.landing;
  const stairRise = floorY - streetY;
  return {
    floorY,
    ceilY,
    platformY,
    streetY,
    halfLength,
    halfWidth: STATION.concourseHalfWidth,
    platformEdge,
    platformOuter,
    platformHalfLength: d.platformLength / 2,
    escalator: { x0: ex0, x1: ex1, rise, run },
    roofOpening: { x0: ex0 + 1.0, x1: ex0 + through + 0.6, z0: CONCOURSE.escalator.up[0] - 0.15, z1: CONCOURSE.escalator.down[1] + 0.15 },
    landing: { x0: ex1, x1: ex1 + CONCOURSE.landing.length, z0: platformOuter, z1: CONCOURSE.landing.z1 },
    screenGap: { x0: ex1 + 0.45, x1: ex1 + CONCOURSE.landing.length - 0.25 },
    stairs: { top: stairTop, bottom: stairTop + stairRise * CONCOURSE.stairs.runPerRise, steps: Math.round(stairRise / CONCOURSE.stairs.riser) },
  };
}
