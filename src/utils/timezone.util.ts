export const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

/**
 * Returns the hour and minute in the specified IANA timezone (24-hour clock).
 */
export function getHourAndMinuteInTZ(date: Date, timeZone: string): { hour: number; minute: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
    timeZone,
  }).formatToParts(date);
  const hour = parseInt(parts.find(p => p.type === 'hour')?.value || '0', 10);
  const minute = parseInt(parts.find(p => p.type === 'minute')?.value || '0', 10);
  return { hour, minute };
}

/**
 * Returns [dayStart, dayEnd) UTC Date boundaries corresponding to the
 * calendar day in Asia/Kolkata (IST, UTC+05:30).
 */
export function getDayBoundsInIST(dateInput: Date | string): { dayStart: Date; dayEnd: Date } {
  const d = new Date(dateInput);
  const shifted = new Date(d.getTime() + IST_OFFSET_MS);
  const utcMidnight = Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate(), 0, 0, 0, 0);
  const dayStart = new Date(utcMidnight - IST_OFFSET_MS);
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);
  return { dayStart, dayEnd };
}
