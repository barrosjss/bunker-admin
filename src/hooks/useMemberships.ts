"use client";

import { useState, useEffect, useCallback } from "react";
import { createClient } from "@/lib/supabase/client";
import {
  Membership,
  MembershipInsert,
  MembershipUpdate,
  MembershipPlan,
  MembershipWithPlan,
} from "@/lib/supabase/types/database";
import { addDays, format } from "date-fns";
import { calculateUnfrozenEndDate } from "@/lib/utils/dates";

export type ClosedMembership = Pick<Membership, "id" | "status">;

/** Los ids viajan en la URL: en lotes para no exceder su largo máximo. */
function chunk<T>(items: T[], size = 100): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
  return chunks;
}

export function useMemberships() {
  const [memberships, setMemberships] = useState<MembershipWithPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const supabase = createClient();

  const fetchMemberships = useCallback(async () => {
    setLoading(true);
    setError(null);

    const { data, error } = await supabase
      .from("memberships")
      .select(`
        *,
        membership_plans (*),
        members (*)
      `)
      .order("created_at", { ascending: false });

    if (error) {
      setError(error.message);
      setLoading(false);
      return;
    }

    setMemberships(data);
    setLoading(false);
  }, [supabase]);

  useEffect(() => {
    fetchMemberships();
  }, [fetchMemberships]);

  const createMembership = async (membershipData: MembershipInsert) => {
    // Primero el pago nuevo y después cerrar lo anterior: si el pago falla, el
    // miembro conserva su membresía tal como estaba.
    const { data, error } = await supabase
      .from("memberships")
      .insert(membershipData)
      .select()
      .single();

    if (error) throw error;

    const { error: cancelError } = await supabase
      .from("memberships")
      .update({ status: "cancelled" })
      .eq("member_id", membershipData.member_id)
      .eq("status", "active")
      .neq("id", data.id);

    // El pago ya quedó registrado: lanzar aquí invitaría a cobrarlo dos veces.
    if (cancelError) console.error("No se pudo cerrar la membresía anterior", cancelError);

    await fetchMemberships();
    return data;
  };

  const updateMembership = async (id: string, membershipData: MembershipUpdate) => {
    const { data, error } = await supabase
      .from("memberships")
      .update(membershipData)
      .eq("id", id)
      .select()
      .single();

    if (error) throw error;
    await fetchMemberships();
    return data;
  };

  const deleteMembership = async (id: string) => {
    const { error } = await supabase
      .from("memberships")
      .delete()
      .eq("id", id);

    if (error) throw error;
    await fetchMemberships();
  };

  /**
   * Cierra todas las membresías vigentes de los miembros (la mora desaparece) y
   * conserva el historial de pagos. `closed` es lo que restoreMemberships
   * necesita para deshacer; `failed` cuenta las que no se pudieron cerrar.
   */
  const retireMembers = async (memberIds: string[]) => {
    const closed: ClosedMembership[] = [];
    let failed = 0;

    for (const ids of chunk(memberIds)) {
      const { data: open, error: fetchError } = await supabase
        .from("memberships")
        .select("id, status")
        .in("member_id", ids)
        .in("status", ["active", "frozen"]);

      if (fetchError) {
        failed += ids.length;
        continue;
      }

      for (const batch of chunk(open)) {
        // RLS puede afectar 0 filas sin dar error: se cuenta lo que devolvió.
        const { data: updated, error } = await supabase
          .from("memberships")
          .update({ status: "cancelled" })
          .in("id", batch.map((m) => m.id))
          .select("id");

        const updatedIds = new Set((error ? [] : updated).map((m) => m.id));
        closed.push(...batch.filter((m) => updatedIds.has(m.id)));
        failed += batch.length - updatedIds.size;
      }
    }

    return { closed, failed };
  };

  const restoreMemberships = async (closed: ClosedMembership[]) => {
    for (const status of ["active", "frozen"] as const) {
      const ids = closed.filter((m) => m.status === status).map((m) => m.id);
      for (const batch of chunk(ids)) {
        const { data, error } = await supabase
          .from("memberships")
          .update({ status })
          .in("id", batch)
          .eq("status", "cancelled")
          .select("id");

        if (error) throw error;
        if (data.length !== batch.length) {
          throw new Error("Algunas membresías no se pudieron restaurar.");
        }
      }
    }
  };

  const freezeMembership = async (id: string) => {
    const { error } = await supabase
      .from("memberships")
      .update({ status: "frozen", frozen_at: new Date().toISOString() })
      .eq("id", id);

    if (error) throw error;
    await fetchMemberships();
  };

  const unfreezeMembership = async (id: string) => {
    const { data: membership, error: fetchError } = await supabase
      .from("memberships")
      .select("end_date, frozen_at")
      .eq("id", id)
      .single();

    if (fetchError) throw fetchError;
    if (!membership || !membership.frozen_at) throw new Error("Membresía no está congelada");

    const newEndDate = calculateUnfrozenEndDate(membership.end_date, membership.frozen_at);

    const { error: updateError } = await supabase
      .from("memberships")
      .update({
        status: "active",
        frozen_at: null,
        end_date: format(newEndDate, "yyyy-MM-dd"),
      })
      .eq("id", id);

    if (updateError) throw updateError;
    await fetchMemberships();
  };

  return {
    memberships,
    loading,
    error,
    refetch: fetchMemberships,
    createMembership,
    updateMembership,
    deleteMembership,
    retireMembers,
    restoreMemberships,
    freezeMembership,
    unfreezeMembership,
  };
}

export function useMembershipPlans() {
  const [plans, setPlans] = useState<MembershipPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const supabase = createClient();

  const fetchPlans = useCallback(async () => {
    setLoading(true);
    setError(null);

    const { data, error } = await supabase
      .from("membership_plans")
      .select("*")
      .eq("is_active", true)
      .order("price");

    if (error) {
      setError(error.message);
      setLoading(false);
      return;
    }

    setPlans(data);
    setLoading(false);
  }, [supabase]);

  useEffect(() => {
    fetchPlans();
  }, [fetchPlans]);

  const createPlan = async (planData: Omit<MembershipPlan, "id" | "created_at">) => {
    const { data, error } = await supabase
      .from("membership_plans")
      .insert(planData)
      .select()
      .single();

    if (error) throw error;
    await fetchPlans();
    return data;
  };

  return {
    plans,
    loading,
    error,
    refetch: fetchPlans,
    createPlan,
  };
}

export function useExpiringMemberships(daysThreshold: number = 7) {
  const [memberships, setMemberships] = useState<MembershipWithPlan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const supabase = createClient();

  const fetchExpiring = useCallback(async () => {
    setLoading(true);
    setError(null);

    const today = format(new Date(), "yyyy-MM-dd");
    const thresholdDate = format(addDays(new Date(), daysThreshold), "yyyy-MM-dd");

    const { data, error } = await supabase
      .from("memberships")
      .select(`
        *,
        membership_plans (*),
        members (*)
      `)
      .eq("status", "active")
      .gte("end_date", today)
      .lte("end_date", thresholdDate)
      .order("end_date");

    if (error) {
      setError(error.message);
      setLoading(false);
      return;
    }

    setMemberships(data);
    setLoading(false);
  }, [supabase, daysThreshold]);

  useEffect(() => {
    fetchExpiring();
  }, [fetchExpiring]);

  return { memberships, loading, error, refetch: fetchExpiring };
}
