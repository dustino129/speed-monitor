export const KMH_PER_MPH = 1.609344;

/** The server sends speeds in km/h. The app shows them in miles per hour. */
export function kmhToMph(kmh: number): number {
  return Math.round((Number(kmh) || 0) / KMH_PER_MPH);
}
