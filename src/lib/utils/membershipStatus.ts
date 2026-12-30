import { differenceInDays, parseISO, startOfDay } from "date-fns";
import type { MembershipWithPlan } from "@/lib/supabase/types/database";
import { todayInGym } from "@/lib/utils/dates";

export type MembershipStatusKey = "none" | "active" | "expiring" | "expired" | "frozen" | "retired";

export interface MembershipStatus {
  status: MembershipStatusKey;
  label: string;
  variant: "default" | "success" | "warning" | "danger" | "info";
  diffDays: number | null;
}

// Fuente única de verdad: usada tanto en el dashboard como en la vista de
// Miembros para que "vencidos"/"por vencer"/"activos" cuenten exactamente lo
// mismo en toda la app. Un pase de 1 día que ya pasó no cuenta como "vencida"
// (mora) — simplemente se consumió u venció sin generar el mismo problema de
// cobro pendiente que una mensualidad vencida.
export function getMembershipStatus(
  membership?: Pick<MembershipWithPlan, "end_date" | "status"> & {
    membership_plans?: { duration_days: number } | null;
  } | null
): MembershipStatus {
  if (!membership?.end_date) {
    return { status: "none", label: "Sin membresía", variant: "default", diffDays: null };
  }
  if (membership.status === "frozen") {
    return { status: "frozen", label: "Congelada", variant: "info", diffDays: null };
  }

  const today = todayInGym();
  const endDate = startOfDay(parseISO(membership.end_date));
  const diffDays = differenceInDays(endDate, today);

  const isDayPass = membership.membership_plans?.duration_days === 1;

  if (diffDays < 0) {
    if (isDayPass) return { status: "none", label: "Pasadía consumido", variant: "default", diffDays };
    return { status: "expired", label: `En mora hace ${Math.abs(diffDays)}d`, variant: "danger", diffDays };
  }

  if (diffDays <= 7) {
    if (isDayPass) return { status: "active", label: "Pasadía Activo", variant: "success", diffDays };
    return { status: "expiring", label: `Vence en ${diffDays}d`, variant: "warning", diffDays };
  }

  return { status: "active", label: "Activa", variant: "success", diffDays };
}

type MembershipPeriod = Pick<MembershipWithPlan, "end_date" | "status">;

function latestByEndDate<T extends MembershipPeriod>(memberships: T[]): T | null {
  return memberships.reduce<T | null>(
    (latest, m) => (!latest || m.end_date > latest.end_date ? m : latest),
    null
  );
}

/** Membresía vigente para el sistema: activa (aunque esté vencida) o congelada. */
export function findCurrentMembership<T extends MembershipPeriod>(
  memberships?: T[] | null
): T | null {
  return latestByEndDate(
    (memberships ?? []).filter((m) => m.status === "active" || m.status === "frozen")
  );
}

/** La vigente o, si está retirado, la última que tuvo. */
export function findLastMembership<T extends MembershipPeriod>(
  memberships?: T[] | null
): T | null {
  return findCurrentMembership(memberships) ?? latestByEndDate(memberships ?? []);
}

/**
 * Estado del miembro según todo su historial. "Retirado" no se guarda: es quien
 * tuvo membresía y hoy no tiene ninguna activa ni congelada. Por eso registrar
 * un pago nuevo lo reactiva sin ningún paso adicional.
 */
export function getMemberStatus(
  memberships?: Parameters<typeof getMembershipStatus>[0][] | null
): MembershipStatus {
  const history = (memberships ?? []).filter((m): m is NonNullable<typeof m> => !!m);
  const current = findCurrentMembership(history);

  if (!current && history.length > 0) {
    return { status: "retired", label: "Retirado", variant: "default", diffDays: null };
  }
  return getMembershipStatus(current);
}
