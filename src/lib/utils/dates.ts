import {
  format,
  formatDistanceToNow,
  addDays,
  differenceInCalendarDays,
  differenceInDays,
  isAfter,
  isBefore,
  parseISO,
  startOfDay,
  endOfDay,
} from "date-fns";
import { es } from "date-fns/locale";

export function formatDate(date: string | Date, formatStr: string = "dd/MM/yyyy"): string {
  const d = typeof date === "string" ? parseISO(date) : date;
  return format(d, formatStr, { locale: es });
}

export function formatDateTime(date: string | Date): string {
  const d = typeof date === "string" ? parseISO(date) : date;
  return format(d, "dd/MM/yyyy HH:mm", { locale: es });
}

export function formatRelative(date: string | Date): string {
  const d = typeof date === "string" ? parseISO(date) : date;
  return formatDistanceToNow(d, { addSuffix: true, locale: es });
}

export function calculateEndDate(startDate: string | Date, durationDays: number): Date {
  const d = typeof startDate === "string" ? parseISO(startDate) : startDate;
  // durationDays - 1 so that end_date is the last inclusive valid day.
  // Example: 1-day pass starting Mar 16 → expires Mar 16 (same day).
  //          30-day plan starting Mar 16 → expires Apr 14.
  return addDays(d, Math.max(0, durationDays - 1));
}

const GYM_TIME_ZONE = "America/Bogota";

/**
 * Medianoche del día actual en el gimnasio. El servidor corre en UTC: desde las
 * 7 p. m. de Colombia, `new Date()` allá ya es mañana.
 */
export function todayInGym(now: Date = new Date()): Date {
  return parseISO(new Intl.DateTimeFormat("en-CA", { timeZone: GYM_TIME_ZONE }).format(now));
}

/** Vencimiento tras descongelar: se devuelve un día por cada día calendario congelado. */
export function calculateUnfrozenEndDate(
  endDate: string,
  frozenAt: string,
  now: Date = new Date()
): Date {
  // parseISO y no new Date(): una fecha sin hora se leería en UTC, un día antes.
  return addDays(parseISO(endDate), Math.max(0, differenceInCalendarDays(now, parseISO(frozenAt))));
}

/** Último instante del día elegido, para vencimientos que incluyen ese día. */
export function endOfDayISO(date: string): string {
  return endOfDay(parseISO(date)).toISOString();
}

export function daysUntilExpiration(endDate: string | Date): number {
  const d = typeof endDate === "string" ? parseISO(endDate) : endDate;
  // Compare calendar days, not exact timestamps — otherwise the result depends
  // on what time of day it's checked (e.g. 9am vs 6pm can shift it by a day).
  return differenceInDays(startOfDay(d), startOfDay(new Date()));
}

export function isExpired(endDate: string | Date): boolean {
  const d = typeof endDate === "string" ? parseISO(endDate) : endDate;
  return isBefore(d, startOfDay(new Date()));
}

export function isExpiringSoon(endDate: string | Date, daysThreshold: number = 7): boolean {
  const d = typeof endDate === "string" ? parseISO(endDate) : endDate;
  const now = new Date();
  const threshold = addDays(now, daysThreshold);
  return isAfter(d, now) && isBefore(d, threshold);
}

export function getTodayRange(): { start: Date; end: Date } {
  const now = new Date();
  return {
    start: startOfDay(now),
    end: endOfDay(now),
  };
}

export function getDateString(date: Date = new Date()): string {
  return format(date, "yyyy-MM-dd");
}
