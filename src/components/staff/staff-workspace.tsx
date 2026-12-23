"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ReauthDialog } from "@/components/auth/reauth-dialog";
import { DraftNotice } from "@/components/pwa/draft-notice";
import { useFormDraft } from "@/components/pwa/use-form-draft";
import { Button } from "@/components/ui/button";
import { getOfflineWriteError } from "@/lib/connectivity";
import { formatIstDateTime } from "@/lib/ist";

interface StaffRow {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  roleId: string;
  roleKey: string;
  roleName: string;
  isActive: boolean;
  onShift: boolean;
  lastSeenAt: string | null;
}

interface RoleRow {
  id: string;
  key: string;
  name: string;
  isSystem: boolean;
  activeUserCount: number;
  permissionKeys: string[];
}

interface PermissionRow {
  id: string;
  key: string;
  description: string;
}

export function StaffWorkspace({
  isOwner,
  currentUserId,
  canViewAudit,
}: {
  isOwner: boolean;
  currentUserId: string;
  canViewAudit: boolean;
}) {
  const [tab, setTab] = useState<"staff" | "roles">("staff");
  const [staff, setStaff] = useState<StaffRow[]>([]);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [allPerms, setAllPerms] = useState<PermissionRow[]>([]);
  const [search, setSearch] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reauthRetry, setReauthRetry] = useState<{ role: RoleRow; permKey: string } | null>(null);

  // Invite form
  const [invEmail, setInvEmail] = useState("");
  const [invName, setInvName] = useState("");
  const [invPhone, setInvPhone] = useState("");
  const [invRoleId, setInvRoleId] = useState("");

  // Custom role form (Owner only)
  const [newRoleKey, setNewRoleKey] = useState("");
  const [newRoleName, setNewRoleName] = useState("");

  const userDraft = useFormDraft({
    formName: "staff-user-create",
    userId: currentUserId,
    currentData: { invEmail, invName, invPhone, invRoleId },
    hasContent: (d) =>
      d.invEmail.trim().length > 0 || d.invName.trim().length > 0 || d.invPhone.trim().length > 0,
    onRestore: (d) => {
      setInvEmail(d.invEmail);
      setInvName(d.invName);
      setInvPhone(d.invPhone);
      if (d.invRoleId) setInvRoleId(d.invRoleId);
    },
  });

  const load = useCallback(async () => {
    setError(null);
    const params = search.trim() ? `?search=${encodeURIComponent(search.trim())}` : "";
    const [stRes, rlRes] = await Promise.all([fetch(`/api/staff${params}`), fetch("/api/roles")]);
    const stJson = (await stRes.json()) as { staff?: StaffRow[]; message?: string };
    const rlJson = (await rlRes.json()) as {
      roles?: RoleRow[];
      permissions?: PermissionRow[];
      message?: string;
    };
    if (!stRes.ok || !rlRes.ok) {
      setError(stJson.message ?? rlJson.message ?? "Could not load staff data.");
      return;
    }
    setStaff(stJson.staff ?? []);
    setRoles(rlJson.roles ?? []);
    setAllPerms(rlJson.permissions ?? []);
    if (!invRoleId) {
      const cashierRole = (rlJson.roles ?? []).find((r) => r.key === "cashier");
      if (cashierRole) setInvRoleId(cashierRole.id);
    }
  }, [invRoleId, search]);

  useEffect(() => {
    void load();
  }, [load]);

  const assignableRoles = isOwner
    ? roles
    : roles.filter((r) => ["cashier", "kitchen", "dispatch"].includes(r.key));

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const offlineError = getOfflineWriteError();
    if (offlineError) {
      setError(offlineError);
      return;
    }
    const res = await fetch("/api/staff", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: invEmail,
        fullName: invName,
        phone: invPhone || null,
        roleId: invRoleId,
      }),
    });
    const json = (await res.json()) as { message?: string };
    if (!res.ok) {
      setError(json.message ?? "Could not invite user.");
      return;
    }
    setInvEmail("");
    setInvName("");
    setInvPhone("");
    await userDraft.clear();
    setNotice("User invited through Supabase Auth.");
    await load();
  }

  async function handleToggleActive(row: StaffRow) {
    setError(null);
    setNotice(null);
    const res = await fetch(`/api/staff/${row.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ isActive: !row.isActive }),
    });
    const json = (await res.json()) as { message?: string };
    if (!res.ok) {
      setError(json.message ?? "Could not update user status.");
      return;
    }
    setNotice(row.isActive ? `Deactivated ${row.fullName}.` : `Reactivated ${row.fullName}.`);
    await load();
  }

  async function handleCreateRole(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const res = await fetch("/api/roles", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key: newRoleKey, name: newRoleName, permissionKeys: [] }),
    });
    const json = (await res.json()) as { message?: string };
    if (!res.ok) {
      setError(json.message ?? "Could not create role.");
      return;
    }
    setNewRoleKey("");
    setNewRoleName("");
    setNotice("Custom role created.");
    await load();
  }

  async function handleToggleRolePerm(role: RoleRow, permKey: string) {
    setError(null);
    setNotice(null);
    const has = role.permissionKeys.includes(permKey);
    const next = has
      ? role.permissionKeys.filter((k) => k !== permKey)
      : [...role.permissionKeys, permKey];
    const res = await fetch(`/api/roles/${role.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ permissionKeys: next }),
    });
    const json = (await res.json()) as { code?: string; message?: string };
    if (res.status === 403 && json.code === "REAUTH_REQUIRED") {
      setReauthRetry({ role, permKey });
      setError("Please re-enter your password to change role permissions.");
      return;
    }
    if (!res.ok) {
      setError(json.message ?? "Could not update permissions.");
      return;
    }
    setNotice(`Updated permissions for ${role.name}.`);
    await load();
  }

  async function handleDeleteRole(role: RoleRow) {
    setError(null);
    setNotice(null);
    const res = await fetch(`/api/roles/${role.id}`, { method: "DELETE" });
    const json = (await res.json()) as { message?: string };
    if (!res.ok) {
      setError(json.message ?? "Could not delete role.");
      return;
    }
    setNotice(`Deleted role ${role.name}.`);
    await load();
  }

  const onShiftCount = staff.filter((s) => s.isActive && s.onShift).length;

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-7xl flex-col gap-6 px-4 py-6 sm:px-6">
      {userDraft.pendingDraft ? (
        <DraftNotice
          savedAt={userDraft.pendingDraft.savedAt}
          label="staff invite draft"
          onRestore={userDraft.restore}
          onDiscard={() => void userDraft.discard()}
        />
      ) : null}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">
            Staff &amp; Security
          </p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">
            Staff Administration &amp; Roles
          </h1>
          <p className="text-xs text-muted-foreground">On shift now: {onShiftCount}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canViewAudit ? (
            <Button asChild variant="secondary">
              <Link href="/audit">Audit Log</Link>
            </Button>
          ) : null}
          <Button asChild variant="outline">
            <Link href="/">Home</Link>
          </Button>
        </div>
      </header>

      {error ? (
        <div
          role="alert"
          className="rounded border border-red-300 bg-red-50 p-3 text-sm text-red-900"
        >
          {error}
        </div>
      ) : null}
      {notice ? (
        <div
          role="status"
          className="rounded border border-emerald-300 bg-emerald-50 p-3 text-sm text-emerald-900"
        >
          {notice}
        </div>
      ) : null}

      <nav className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant={tab === "staff" ? "default" : "outline"}
          onClick={() => setTab("staff")}
        >
          Staff ({staff.length})
        </Button>
        <Button
          type="button"
          size="sm"
          variant={tab === "roles" ? "default" : "outline"}
          onClick={() => setTab("roles")}
        >
          Roles &amp; Permissions ({roles.length})
        </Button>
      </nav>

      {tab === "staff" ? (
        <div className="space-y-4">
          <form
            onSubmit={handleInvite}
            className="grid gap-3 rounded-md border border-border bg-card p-4 sm:grid-cols-2 lg:grid-cols-5"
          >
            <input
              required
              type="email"
              placeholder="Email address"
              aria-label="Invite email"
              value={invEmail}
              onChange={(e) => setInvEmail(e.target.value)}
              className="rounded border border-input bg-background px-2 py-1.5 text-sm"
            />
            <input
              required
              placeholder="Display name"
              aria-label="Invite display name"
              value={invName}
              onChange={(e) => setInvName(e.target.value)}
              className="rounded border border-input bg-background px-2 py-1.5 text-sm"
            />
            <input
              placeholder="Phone (optional)"
              aria-label="Invite phone"
              value={invPhone}
              onChange={(e) => setInvPhone(e.target.value)}
              className="rounded border border-input bg-background px-2 py-1.5 text-sm"
            />
            <select
              required
              aria-label="Invite role"
              value={invRoleId}
              onChange={(e) => setInvRoleId(e.target.value)}
              className="rounded border border-input bg-background px-2 py-1.5 text-sm"
            >
              {assignableRoles.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
            <Button type="submit" size="sm">
              Invite user
            </Button>
          </form>

          <input
            placeholder="Search by name or email…"
            aria-label="Search staff"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full max-w-sm rounded border border-input bg-background px-3 py-1.5 text-sm"
          />

          <div className="flex flex-col gap-2">
            {staff.map((row) => {
              const canEditRow =
                isOwner || ["cashier", "kitchen", "dispatch"].includes(row.roleKey);
              return (
                <div
                  key={row.id}
                  className="flex flex-col gap-2 rounded-md border border-border bg-card p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{row.fullName}</span>
                      <span className="rounded bg-secondary px-1.5 py-0.5 text-[11px] font-semibold">
                        {row.roleName}
                      </span>
                      <span
                        className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${
                          row.onShift
                            ? "border-emerald-300 bg-emerald-50 text-emerald-900"
                            : "border-slate-300 bg-slate-100 text-slate-700"
                        }`}
                      >
                        {row.onShift ? "ON SHIFT" : "OFF SHIFT"}
                      </span>
                      {!row.isActive ? (
                        <span className="rounded border border-red-300 bg-red-50 px-1.5 py-0.5 text-[11px] font-semibold text-red-900">
                          DEACTIVATED
                        </span>
                      ) : null}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {row.email ?? "—"}
                      {row.lastSeenAt ? ` · Last seen ${formatIstDateTime(row.lastSeenAt)}` : ""}
                    </p>
                  </div>
                  {canEditRow && row.id !== currentUserId ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => void handleToggleActive(row)}
                    >
                      {row.isActive ? "Deactivate" : "Reactivate"}
                    </Button>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {isOwner ? (
            <form
              onSubmit={handleCreateRole}
              className="flex flex-wrap items-end gap-2 rounded-md border border-border bg-card p-4"
            >
              <input
                required
                placeholder="Role key (e.g. shift_lead)"
                aria-label="New role key"
                value={newRoleKey}
                onChange={(e) => setNewRoleKey(e.target.value)}
                className="rounded border border-input bg-background px-2 py-1.5 text-sm"
              />
              <input
                required
                placeholder="Role display name"
                aria-label="New role name"
                value={newRoleName}
                onChange={(e) => setNewRoleName(e.target.value)}
                className="rounded border border-input bg-background px-2 py-1.5 text-sm"
              />
              <Button type="submit" size="sm">
                Create custom role
              </Button>
            </form>
          ) : (
            <p className="text-xs text-muted-foreground">
              Permission sets are read-only for Managers (Owner only per DEC-03 / DEC-40).
            </p>
          )}

          <div className="space-y-3">
            {roles.map((role) => (
              <div key={role.id} className="space-y-2 rounded-md border border-border bg-card p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold">{role.name}</span>{" "}
                    <code className="rounded bg-secondary px-1.5 py-0.5 text-xs">{role.key}</code>{" "}
                    <span className="text-xs text-muted-foreground">
                      · {role.isSystem ? "System role" : "Custom role"} · {role.activeUserCount}{" "}
                      active
                    </span>
                  </div>
                  {isOwner && !role.isSystem ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => void handleDeleteRole(role)}
                    >
                      Delete role
                    </Button>
                  ) : null}
                </div>
                <div className="grid gap-1 text-xs sm:grid-cols-2 lg:grid-cols-3">
                  {allPerms.map((p) => (
                    <label key={p.key} className="flex items-center gap-1.5">
                      <input
                        type="checkbox"
                        disabled={!isOwner}
                        checked={role.permissionKeys.includes(p.key)}
                        onChange={() => void handleToggleRolePerm(role, p.key)}
                      />
                      <span className="font-mono text-[11px]">{p.key}</span>
                    </label>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
      <ReauthDialog
        open={reauthRetry !== null}
        title="Confirm identity to change role permissions"
        onClose={() => setReauthRetry(null)}
        onConfirmed={() => {
          const retry = reauthRetry;
          setReauthRetry(null);
          if (retry) {
            void handleToggleRolePerm(retry.role, retry.permKey);
          }
        }}
      />
    </main>
  );
}
