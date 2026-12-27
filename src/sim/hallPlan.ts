/** Measurements of the underground platform hall (m), from the middle of the station at rail level. */
export const HALL = {
  /** Platform surface above the rails, and where it starts and ends either side of the tracks. */
  floor: 1.1,
  edge: 3.62,
  wall: 12.4,
  ceiling: 7,
  /** Half the platform, and the end walls where the tunnels begin. */
  half: 46,
  end: 58,
};

/** Coach centres 22.6 m apart. End coaches have their doors in different places, and mirror each other. */
const MIDDLE = [-8.55, -2.85, 2.85, 8.55];
const CAB = [-8.6, -3.2, 2.2, 7.3];
/** Where a stopped train's doors are along the platform. */
export const DOORS = [...CAB.map((x) => -33.9 - x), ...MIDDLE.map((x) => x - 11.3), ...MIDDLE.map((x) => x + 11.3), ...CAB.map((x) => 33.9 + x)].sort((a, b) => a - b);
