"use client";

import { useState, useMemo, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useMembers } from "@/hooks/useMembers";
import { useMemberships, type ClosedMembership } from "@/hooks/useMemberships";
import {
  Button, Checkbox, Input, Spinner, EmptyState, Select,
  Table, TableHeader, TableRow, TableHead, TableBody, TableCell, Badge, Modal, ModalFooter
} from "@/components/ui";
import { PaymentModal, EditMembershipModal, EditMemberProfileModal } from "@/components/members";
import { Header } from "@/components/layout";
import { Search, Users, Mail, Phone, MessageCircle, Pencil, UserCog, UserX } from "lucide-react";
import { parseISO, isValid, format } from "date-fns";
import { es } from "date-fns/locale";
import type { MembershipWithPlan, MemberWithMembership } from "@/lib/supabase/types/database";
import {
  findLastMembership,
  getMemberStatus,
  type MembershipStatus,
  type MembershipStatusKey,
} from "@/lib/utils/membershipStatus";
import { cn } from "@/lib/utils/formatting";

type StatusFilter = "all" | MembershipStatusKey;
type OverdueRange = "all" | "1-7" | "8-30" | "30+";
type SortKey = "name" | "oldest" | "newest";

/** El color nunca va solo: siempre lo acompaña el nombre del estado. */
const STATUSES: {
  key: MembershipStatusKey;
  label: string;
  text: string;
  bar: string;
  border: string;
}[] = [
  { key: "active", label: "Al día", text: "text-success", bar: "bg-success", border: "border-l-success" },
  { key: "expiring", label: "Por vencer", text: "text-warning", bar: "bg-warning", border: "border-l-warning" },
  { key: "expired", label: "En mora", text: "text-danger", bar: "bg-danger", border: "border-l-danger" },
  { key: "frozen", label: "Congelados", text: "text-blue-400", bar: "bg-blue-500", border: "border-l-blue-500" },
  { key: "none", label: "Sin membresía", text: "text-text-secondary", bar: "bg-neutral-500", border: "border-l-neutral-500" },
  { key: "retired", label: "Retirados", text: "text-text-secondary", bar: "bg-neutral-700", border: "border-l-neutral-700" },
];

const OVERDUE_RANGES: { key: OverdueRange; label: string; matches: (days: number) => boolean }[] = [
  { key: "all", label: "Toda la mora", matches: () => true },
  { key: "1-7", label: "1 a 7 días", matches: (d) => d <= 7 },
  { key: "8-30", label: "8 a 30 días", matches: (d) => d > 7 && d <= 30 },
  { key: "30+", label: "Más de 30 días", matches: (d) => d > 30 },
];

function parseFilter(value: string | null): StatusFilter {
  return STATUSES.find((s) => s.key === value)?.key ?? "all";
}

interface MemberRow {
  member: MemberWithMembership;
  ms: MembershipStatus;
  /** La vigente o, si está retirado, la última que tuvo. */
  membership: MembershipWithPlan | null;
}

function compareRows(a: MemberRow, b: MemberRow, sort: SortKey) {
  if (sort === "name") return a.member.name.localeCompare(b.member.name, "es");
  const endA = a.membership?.end_date;
  const endB = b.membership?.end_date;
  // Sin fecha, siempre al final.
  if (!endA || !endB) return Number(!endA) - Number(!endB);
  return sort === "oldest" ? endA.localeCompare(endB) : endB.localeCompare(endA);
}

function formatDate(dateString?: string | null) {
  if (!dateString) return "-";
  try {
    const d = parseISO(dateString);
    return isValid(d) ? format(d, "dd MMM yyyy", { locale: es }) : "-";
  } catch { return "-"; }
}

function MembersContent() {
  const searchParams = useSearchParams();
  const initialFilter = parseFilter(searchParams.get("filter"));

  const { members, loading, error, refetch, deleteMember } = useMembers();
  const { unfreezeMembership, retireMembers, restoreMemberships } = useMemberships();
  const [search, setSearch] = useState("");
  const [membershipFilter, setMembershipFilter] = useState<StatusFilter>(initialFilter);
  const [overdueRange, setOverdueRange] = useState<OverdueRange>("all");
  const [planFilter, setPlanFilter] = useState("all");
  const [sort, setSort] = useState<SortKey>("name");
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [retiring, setRetiring] = useState<MemberRow[]>([]);
  const [isRetiring, setIsRetiring] = useState(false);
  const [undo, setUndo] = useState<{ closed: ClosedMembership[]; message: string } | null>(null);
  const [isUndoing, setIsUndoing] = useState(false);
  const [retireError, setRetireError] = useState<string | null>(null);
  const [isPaymentModalOpen, setIsPaymentModalOpen] = useState(false);
  const [selectedMemberId, setSelectedMemberId] = useState<string | undefined>();
  const [selectedPlanId, setSelectedPlanId] = useState<string | undefined>();
  const [editingMember, setEditingMember] = useState<MemberWithMembership | null>(null);
  const [editingProfileMember, setEditingProfileMember] = useState<MemberWithMembership | null>(null);
  const [deletingMember, setDeletingMember] = useState<MemberWithMembership | null>(null);
  const [unfreezingMember, setUnfreezingMember] = useState<MemberWithMembership | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [isUnfreezing, setIsUnfreezing] = useState(false);

  const rows = useMemo<MemberRow[]>(
    () =>
      members.map((member) => ({
        member,
        ms: getMemberStatus(member.memberships),
        membership: findLastMembership(member.memberships),
      })),
    [members]
  );

  const counts = useMemo(() => {
    const result = { active: 0, expiring: 0, expired: 0, frozen: 0, none: 0, retired: 0 };
    rows.forEach((row) => { result[row.ms.status] += 1; });
    return result;
  }, [rows]);
  const currentTotal = rows.length - counts.retired;

  const planOptions = useMemo(() => {
    const names = new Map<string, string>();
    rows.forEach(({ membership }) => {
      const plan = membership?.membership_plans;
      if (plan) names.set(plan.id, plan.name);
    });
    return [
      { value: "all", label: "Todos los planes" },
      ...Array.from(names, ([value, label]) => ({ value, label }))
        .sort((a, b) => a.label.localeCompare(b.label, "es")),
    ];
  }, [rows]);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    const range = OVERDUE_RANGES.find((r) => r.key === overdueRange);

    return rows
      .filter(({ member, ms, membership }) => {
        const matchesSearch =
          !query ||
          member.name.toLowerCase().includes(query) ||
          member.email?.toLowerCase().includes(query) ||
          member.phone?.includes(query);

        // "Todos" oculta a los retirados, salvo al buscar: si uno vuelve, la
        // administradora lo escribe y tiene que aparecer.
        const matchesStatus =
          membershipFilter === "all"
            ? ms.status !== "retired" || !!query
            : ms.status === membershipFilter;

        const matchesRange =
          membershipFilter !== "expired" || !range || range.matches(Math.abs(ms.diffDays ?? 0));

        const matchesPlan = planFilter === "all" || membership?.plan_id === planFilter;

        return matchesSearch && matchesStatus && matchesRange && matchesPlan;
      })
      .sort((a, b) => compareRows(a, b, sort));
  }, [rows, search, membershipFilter, overdueRange, planFilter, sort]);

  // Solo cuenta lo seleccionado que está a la vista: nunca se retira a alguien
  // que un filtro dejó oculto.
  const selectable = filtered.filter((row) => row.ms.status === "expired");
  const selectedRows = selectable.filter((row) => selectedIds.has(row.member.id));
  const allSelected = selectable.length > 0 && selectedRows.length === selectable.length;

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const handleRetire = async () => {
    setIsRetiring(true);
    setRetireError(null);
    try {
      const { closed, failed } = await retireMembers(retiring.map((row) => row.member.id));
      setUndo(
        closed.length > 0
          ? {
              closed,
              message:
                failed > 0
                  ? "Se retiró solo una parte de los miembros."
                  : retiring.length === 1
                    ? `${retiring[0].member.name} quedó como retirado.`
                    : `${retiring.length} miembros quedaron como retirados.`,
            }
          : null
      );
      if (failed > 0) {
        setRetireError("Algunos miembros no se pudieron retirar. Revisa la lista e intenta de nuevo.");
      }
      setSelectedIds(new Set());
    } catch (err) {
      console.error("Error al retirar miembros", err);
      setRetireError("No se pudo completar el retiro. Revisa la lista e intenta de nuevo.");
    } finally {
      setIsRetiring(false);
      setRetiring([]);
      refetch();
    }
  };

  const handleUndo = async () => {
    if (!undo) return;
    setIsUndoing(true);
    setRetireError(null);
    try {
      await restoreMemberships(undo.closed);
    } catch (err) {
      console.error("Error al deshacer el retiro", err);
      setRetireError("No se pudo deshacer por completo. Revisa el estado de los miembros.");
    } finally {
      setIsUndoing(false);
      setUndo(null);
      refetch();
    }
  };

  const handleWhatsApp = (
    e: React.MouseEvent,
    member: MemberWithMembership,
    ms: MembershipStatus
  ) => {
    e.stopPropagation();
    if (!member.phone) return;
    let phone = member.phone.replace(/\D/g, "");
    if (!phone.startsWith("57") && phone.length === 10) phone = "57" + phone;

    const endFormatted = formatDate(member.current_membership?.end_date);
    const msg = ms.status === "expiring"
      ? `Hola ${member.name}, te recordamos que tu membresía vence el ${endFormatted}. ¡Te esperamos para renovar! 💪`
      : `Hola ${member.name}, tu membresía venció el ${endFormatted}. Renuévala pronto para seguir entrenando. ¡Te esperamos! 🏋️`;

    window.open(`https://wa.me/${phone}?text=${encodeURIComponent(msg)}`, "_blank");
  };

  const openPayment = (e: React.MouseEvent, member: MemberWithMembership) => {
    e.stopPropagation();
    setSelectedMemberId(member.id);
    setSelectedPlanId(member.current_membership?.plan_id ?? undefined);
    setIsPaymentModalOpen(true);
  };

  const openEdit = (e: React.MouseEvent, member: MemberWithMembership) => {
    e.stopPropagation();
    setEditingMember(member);
  };

  const openEditProfile = (e: React.MouseEvent, member: MemberWithMembership) => {
    e.stopPropagation();
    setEditingProfileMember(member);
  };



  const handleDelete = async () => {
    if (!deletingMember) return;
    setIsDeleting(true);
    try {
      await deleteMember(deletingMember.id);
      setDeletingMember(null);
    } catch (err) {
      console.error("Error al eliminar miembro", err);
      alert("No se pudo eliminar el miembro. Puede que tenga pagos asociados.");
    } finally {
      setIsDeleting(false);
    }
  };

  const handleUnfreeze = async () => {
    if (!unfreezingMember || !unfreezingMember.current_membership) return;
    setIsUnfreezing(true);
    try {
      await unfreezeMembership(unfreezingMember.current_membership.id);
      setUnfreezingMember(null);
      refetch();
    } catch (err) {
      console.error("Error al descongelar membresía", err);
      alert(err instanceof Error ? err.message : "Error al descongelar");
    } finally {
      setIsUnfreezing(false);
    }
  };

  return (
    <div>
      <Header title="Miembros" showSearch={false} />

      <div className="p-6">
        {/* Resumen: proporción por estado y tarjetas que filtran */}
        {!loading && currentTotal > 0 && (
          <div className="flex h-2.5 gap-0.5 rounded-full overflow-hidden mb-3" aria-hidden="true">
            {STATUSES.filter((s) => s.key !== "retired" && counts[s.key] > 0).map((s) => (
              <div key={s.key} className={s.bar} style={{ flexGrow: counts[s.key], flexBasis: 0 }} />
            ))}
          </div>
        )}
        <div className="grid grid-cols-3 sm:grid-cols-4 xl:grid-cols-7 gap-2 mb-4">
          {[
            { key: "all" as const, label: "Todos", text: "text-text-primary", bar: "bg-white", count: currentTotal },
            ...STATUSES.map((s) => ({ ...s, count: counts[s.key] })),
          ].map((s) => (
            <button
              key={s.key}
              type="button"
              aria-pressed={membershipFilter === s.key}
              onClick={() => setMembershipFilter(s.key)}
              className={cn(
                "rounded-xl border border-border bg-surface p-3 text-left transition-all",
                membershipFilter === s.key ? "ring-2 ring-primary" : "hover:ring-1 hover:ring-border"
              )}
            >
              <span className="flex items-center gap-1.5 text-xs text-text-secondary">
                <span className={cn("h-2 w-2 shrink-0 rounded-full", s.bar)} />
                {s.label}
              </span>
              <span className={cn("block text-2xl font-bold", s.text)}>{s.count}</span>
            </button>
          ))}
        </div>

        {/* Antigüedad de la mora */}
        {membershipFilter === "expired" && (
          <div className="flex flex-wrap gap-2 mb-4">
            {OVERDUE_RANGES.map((r) => (
              <button
                key={r.key}
                type="button"
                aria-pressed={overdueRange === r.key}
                onClick={() => setOverdueRange(r.key)}
                className={cn(
                  "min-h-touch rounded-full border px-4 text-sm font-medium transition-colors",
                  overdueRange === r.key
                    ? "border-danger bg-danger/10 text-danger"
                    : "border-border text-text-secondary hover:text-text-primary"
                )}
              >
                {r.label}
              </button>
            ))}
          </div>
        )}

        {/* Filtros */}
        <div className="flex flex-col md:flex-row gap-3 mb-6">
          <div className="flex-1 md:max-w-md">
            <Input
              type="search"
              placeholder="Buscar por nombre, email o teléfono..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              leftIcon={<Search className="h-5 w-5" />}
            />
          </div>
          <div className="grid grid-cols-2 gap-3 md:flex">
            <div className="md:w-52">
              <Select
                aria-label="Filtrar por plan"
                value={planFilter}
                onChange={(e) => setPlanFilter(e.target.value)}
                options={planOptions}
              />
            </div>
            <div className="md:w-60">
              <Select
                aria-label="Ordenar"
                value={sort}
                onChange={(e) => setSort(e.target.value as SortKey)}
                options={[
                  { value: "name", label: "Nombre (A-Z)" },
                  { value: "oldest", label: "Vencimiento más antiguo" },
                  { value: "newest", label: "Vencimiento más reciente" },
                ]}
              />
            </div>
          </div>
        </div>

        {retireError && (
          <p role="alert" className="mb-4 rounded-lg border border-danger/20 bg-danger/10 p-3 text-sm text-danger">
            {retireError}
          </p>
        )}

        {undo && (
          <div role="status" className="mb-4 flex items-center justify-between gap-3 rounded-lg border border-border bg-surface-elevated p-3">
            <p className="text-sm text-text-primary">{undo.message}</p>
            <Button variant="secondary" size="sm" isLoading={isUndoing} onClick={handleUndo}>
              Deshacer
            </Button>
          </div>
        )}

        {/* Selección múltiple: solo personas en mora */}
        {!loading && selectable.length > 0 && (
          <div className="sticky top-20 z-20 mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface px-4 py-2">
            <div>
              <Checkbox
                id="select-all-overdue"
                label={
                  selectedRows.length > 0
                    ? `${selectedRows.length} de ${selectable.length} en mora`
                    : `Seleccionar en mora (${selectable.length})`
                }
                checked={allSelected}
                onChange={() =>
                  setSelectedIds(allSelected ? new Set() : new Set(selectable.map((row) => row.member.id)))
                }
              />
            </div>
            <Button
              variant="secondary"
              size="sm"
              disabled={selectedRows.length === 0}
              onClick={() => setRetiring(selectedRows)}
            >
              <UserX className="h-4 w-4 mr-1.5" />
              Retirar seleccionados
            </Button>
          </div>
        )}

        {/* Table */}
        {loading ? (
          <div className="flex items-center justify-center py-16">
            <Spinner size="lg" />
          </div>
        ) : error ? (
          <p className="text-center py-12 text-danger">{error}</p>
        ) : filtered.length === 0 ? (
          <EmptyState
            icon={Users}
            title="Sin miembros"
            description={members.length > 0 ? "Nadie coincide con la búsqueda o los filtros." : "Aún no hay miembros registrados."}
          />
        ) : (
          <div className="bg-surface rounded-xl border border-border overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Miembro</TableHead>
                  <TableHead>Contacto</TableHead>
                  <TableHead>Membresía</TableHead>
                  <TableHead>Inicio</TableHead>
                  <TableHead>Vencimiento</TableHead>
                  <TableHead className="text-right">Acciones</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((row) => {
                  const { member, ms, membership } = row;
                  const hasMembership = !!member.current_membership;
                  const isRetired = ms.status === "retired";
                  const border = STATUSES.find((s) => s.key === ms.status)?.border;

                  return (
                    <TableRow key={member.id}>
                      {/* Nombre */}
                      <TableCell className={cn("border-l-4", border)}>
                        <div className="flex items-center gap-3">
                          {ms.status === "expired" && (
                            <div className="shrink-0">
                              <Checkbox
                                aria-label={`Seleccionar a ${member.name}`}
                                checked={selectedIds.has(member.id)}
                                onChange={() => toggleSelected(member.id)}
                              />
                            </div>
                          )}
                          <div className="flex flex-col gap-1">
                            <p className={cn("font-medium", isRetired ? "text-text-secondary" : "text-text-primary")}>
                              {member.name}
                            </p>
                            {member.birth_date && (
                              <p className="text-xs text-text-secondary">
                                {formatDate(member.birth_date)}
                              </p>
                            )}
                          </div>
                        </div>
                      </TableCell>

                      {/* Contacto */}
                      <TableCell>
                        <div className="flex flex-col gap-1 text-sm text-text-secondary">
                          {member.phone && (
                            <div className="flex items-center gap-1.5">
                              <Phone className="h-3.5 w-3.5 shrink-0" />
                              <span>{member.phone}</span>
                            </div>
                          )}
                          {member.email && (
                            <div className="flex items-center gap-1.5">
                              <Mail className="h-3.5 w-3.5 shrink-0" />
                              <span>{member.email}</span>
                            </div>
                          )}
                        </div>
                      </TableCell>

                      {/* Estado membresía */}
                      <TableCell>
                        <div className="flex flex-col items-start gap-1">
                          {membership && (
                            <span className={cn("text-sm font-medium", isRetired ? "text-text-secondary" : "text-text-primary")}>
                              {isRetired && "Último: "}
                              {membership.membership_plans?.name || "Plan sin nombre"}
                            </span>
                          )}
                          <Badge variant={ms.variant} className="whitespace-nowrap">{ms.label}</Badge>
                        </div>
                      </TableCell>

                      {/* Fecha inicio */}
                      <TableCell>
                        <span className="text-sm text-text-primary">
                          {formatDate(membership?.start_date)}
                        </span>
                      </TableCell>

                      {/* Fecha vencimiento */}
                      <TableCell>
                        <span className={`text-sm font-medium ${
                          ms.status === "expired" ? "text-danger" :
                          ms.status === "expiring" ? "text-warning" :
                          "text-text-primary"
                        }`}>
                          {formatDate(membership?.end_date)}
                        </span>
                      </TableCell>

                      {/* Acciones */}
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-2">
                          {(ms.status === "expiring" || ms.status === "expired") && member.phone && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="px-2"
                              title="Enviar recordatorio por WhatsApp"
                              onClick={(e) => handleWhatsApp(e, member, ms)}
                            >
                              <MessageCircle className="h-4 w-4 text-green-500" />
                            </Button>
                          )}
                          {ms.status === "expired" && (
                            <Button variant="ghost" size="sm" onClick={() => setRetiring([row])}>
                              <UserX className="h-4 w-4 mr-1.5" />
                              Retirar
                            </Button>
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            className="px-2"
                            title="Editar datos personales"
                            onClick={(e) => openEditProfile(e, member)}
                          >
                            <UserCog className="h-4 w-4" />
                          </Button>
                          <Button
                            variant="ghost"
                            size="sm"
                            className="px-2"
                            title="Gestionar membresía"
                            onClick={(e) => openEdit(e, member)}
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button
                            variant={ms.status === "frozen" ? "primary" : hasMembership ? "secondary" : "primary"}
                            size="sm"
                            onClick={(e) => {
                              if (ms.status === "frozen") {
                                e.stopPropagation();
                                setUnfreezingMember(member);
                              } else {
                                openPayment(e, member);
                              }
                            }}
                          >
                            {ms.status === "frozen" ? "Descongelar" : hasMembership ? "Renovar" : isRetired ? "Reactivar" : "Activar"}
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </div>

      <PaymentModal
        isOpen={isPaymentModalOpen}
        onClose={() => { setIsPaymentModalOpen(false); setSelectedMemberId(undefined); setSelectedPlanId(undefined); }}
        preselectedMemberId={selectedMemberId}
        preselectedPlanId={selectedPlanId}
        onSuccess={() => { setIsPaymentModalOpen(false); setSelectedMemberId(undefined); setSelectedPlanId(undefined); setUndo(null); refetch(); }}
      />

      {editingProfileMember && (
        <EditMemberProfileModal
          isOpen={!!editingProfileMember}
          onClose={() => setEditingProfileMember(null)}
          member={editingProfileMember}
          onSuccess={() => { setEditingProfileMember(null); refetch(); }}
        />
      )}

      {editingMember && (
        <EditMembershipModal
          isOpen={!!editingMember}
          onClose={() => setEditingMember(null)}
          member={editingMember}
          onSuccess={() => { setEditingMember(null); refetch(); }}
          onRequestDelete={() => setDeletingMember(editingMember)}
          onRequestRetire={() => setRetiring(rows.filter((row) => row.member.id === editingMember.id))}
        />
      )}

      {retiring.length > 0 && (
        <Modal
          isOpen
          onClose={() => { if (!isRetiring) setRetiring([]); }}
          title={retiring.length === 1 ? "Retirar miembro" : `Retirar ${retiring.length} miembros`}
        >
          <ul className="mb-4 max-h-48 overflow-y-auto rounded-lg border border-border divide-y divide-border">
            {retiring.map(({ member, ms }) => (
              <li key={member.id} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                <span className="text-text-primary">{member.name}</span>
                <span className="shrink-0 text-text-secondary">{ms.label}</span>
              </li>
            ))}
          </ul>
          <p className="text-text-secondary text-sm mb-4">
            Se cierra la membresía y deja de contar como mora. Se conservan los datos, rutinas y pagos. Para volver, se registra una membresía nueva.
          </p>
          {retiring.some(({ ms }) => ["active", "expiring", "frozen"].includes(ms.status)) && (
            <p className="text-warning text-sm mb-4">
              Esta membresía aún no ha vencido: se perderán los días que le quedan.
            </p>
          )}
          <ModalFooter className="flex w-full gap-3 mt-4">
            <Button type="button" variant="secondary" className="flex-1 justify-center" onClick={() => setRetiring([])} disabled={isRetiring}>
              Cancelar
            </Button>
            <Button type="button" variant="primary" className="flex-1 justify-center" isLoading={isRetiring} onClick={handleRetire}>
              Retirar
            </Button>
          </ModalFooter>
        </Modal>
      )}

      {deletingMember && (
        <Modal isOpen={!!deletingMember} onClose={() => setDeletingMember(null)} title="Eliminar miembro">
          <p className="text-text-secondary text-sm mb-4">
            ¿Estás seguro de eliminar a <span className="font-semibold text-text-primary">{deletingMember.name}</span>? 
            Esta acción no se puede deshacer y eliminará también su historial de pagos y rutinas.
          </p>
          <ModalFooter className="flex w-full gap-3 mt-4">
            <Button type="button" variant="secondary" className="flex-1 justify-center" onClick={() => setDeletingMember(null)} disabled={isDeleting}>
              Cancelar
            </Button>
            <Button type="button" variant="danger" className="flex-1 justify-center" isLoading={isDeleting} onClick={handleDelete}>
              Eliminar
            </Button>
          </ModalFooter>
        </Modal>
      )}

      {unfreezingMember && (
        <Modal isOpen={!!unfreezingMember} onClose={() => setUnfreezingMember(null)} title="Descongelar membresía">
          <p className="text-text-secondary text-sm mb-4">
            Al descongelar la membresía de <span className="font-semibold text-text-primary">{unfreezingMember.name}</span>, se calcularán los días que estuvo congelada y se sumarán automáticamente a su fecha de vencimiento actual. ¿Deseas continuar?
          </p>
          <ModalFooter className="flex w-full gap-3 mt-4">
            <Button type="button" variant="secondary" className="flex-1 justify-center" onClick={() => setUnfreezingMember(null)} disabled={isUnfreezing}>
              Cancelar
            </Button>
            <Button type="button" variant="primary" className="flex-1 justify-center" isLoading={isUnfreezing} onClick={handleUnfreeze}>
              Descongelar
            </Button>
          </ModalFooter>
        </Modal>
      )}
    </div>
  );
}

export default function AdminMembersPage() {
  return (
    <Suspense fallback={
      <div className="flex items-center justify-center min-h-screen">
        <Spinner size="lg" />
      </div>
    }>
      <MembersContent />
    </Suspense>
  );
}
