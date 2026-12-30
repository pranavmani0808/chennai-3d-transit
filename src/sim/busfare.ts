/**
 * MTC's fares for one adult, by the number of stages travelled, from 1 to 30: https://mtcbus.tn.gov.in/Home/fares
 * (in effect since 29 January 2018, read on 29 December 2026). A timetable does not say which kind of bus will come.
 */
const ORDINARY = [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 15, 16, 16, 17, 17, 18, 18, 19, 19, 20, 20, 21, 21, 22, 22, 23, 23, 24, 24];
const DELUXE = [11, 13, 15, 17, 19, 21, 23, 25, 27, 29, 31, 31, 33, 33, 35, 35, 37, 37, 39, 39, 41, 41, 43, 43, 45, 45, 47, 47, 49, 49];

export interface BusFare {
  ordinary: number;
  deluxe: number;
}

/** The fare between two places on a route, given as twice the stages passed; an odd number lies between two stages and pays for both. */
export function busFare(from: number, to: number): BusFare {
  const stages = Math.min(30, Math.max(1, Math.ceil(to / 2) - Math.floor(from / 2)));
  return { ordinary: ORDINARY[stages - 1], deluxe: DELUXE[stages - 1] };
}
