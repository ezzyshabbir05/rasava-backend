import { and, asc, desc, eq, inArray } from 'drizzle-orm';
import { db } from '@/db';
import {
  outlets,
  userOutletAccess,
  userOutletPermissions,
  users,
} from '@/db/schema';
import { withTenantTx } from '@/db/rls';
import { canSee, requireOutletPermission, requireWebAccess, type AuthContext } from '@/lib/authz';
import type { ManageableOutlet, MemberView } from './staff-client';

export async function loadStaffData(ctx: AuthContext) {
  const manageableOutlets: ManageableOutlet[] = ctx.assignments
    .filter((a) => canSee(a, 'web.staff.manage'))
    .map((a) => ({
      outletId: a.outletId,
      outletCode: a.outletCode,
      tradeName: a.tradeName,
      city: a.city,
      isOwner: a.isOwner,
      permissions: a.permissions,
      maxDiscountBps: a.maxDiscountBps,
      maxVoidMinor: a.maxVoidMinor,
    }));

  const manageableIds = manageableOutlets.map((o) => o.outletId);

  const userRows = await db
    .select({
      id: users.id,
      username: users.username,
      fullName: users.name,
      email: users.email,
      hasRealEmail: users.hasRealEmail,
      phone: users.phone,
      isOwner: users.isOwner,
      canAccessMultipleOutlets: users.canAccessMultipleOutlets,
      primaryOutletId: users.primaryOutletId,
      posPinHash: users.posPinHash,
      isActive: users.isActive,
    })
    .from(users)
    .where(eq(users.tenantId, ctx.tenantId))
    .orderBy(desc(users.isOwner), asc(users.name), asc(users.username));

  const accessByUser = await withTenantTx(ctx.tenantId, async (tx) => {
    const map = new Map<string, MemberView['outletAccess']>();
    if (manageableIds.length === 0) return map;

    const accessRows = await tx
      .select({
        userId: userOutletAccess.userId,
        outletId: userOutletAccess.outletId,
        outletCode: outlets.outletCode,
        tradeName: outlets.tradeName,
        title: userOutletAccess.title,
        maxDiscountBps: userOutletAccess.maxDiscountBps,
        maxVoidMinor: userOutletAccess.maxVoidMinor,
        isActive: userOutletAccess.isActive,
      })
      .from(userOutletAccess)
      .innerJoin(
        outlets,
        and(eq(outlets.id, userOutletAccess.outletId), eq(outlets.tenantId, userOutletAccess.tenantId)),
      )
      .where(
        and(
          eq(userOutletAccess.tenantId, ctx.tenantId),
          inArray(userOutletAccess.outletId, manageableIds),
        ),
      )
      .orderBy(asc(outlets.tradeName));

    const permRows = await tx
      .select({
        userId: userOutletPermissions.userId,
        outletId: userOutletPermissions.outletId,
        permissionCode: userOutletPermissions.permissionCode,
      })
      .from(userOutletPermissions)
      .where(
        and(
          eq(userOutletPermissions.tenantId, ctx.tenantId),
          inArray(userOutletPermissions.outletId, manageableIds),
        ),
      );

    const permsKeyed = new Map<string, string[]>();
    for (const p of permRows) {
      const k = `${p.userId}:${p.outletId}`;
      const list = permsKeyed.get(k) ?? [];
      list.push(p.permissionCode);
      permsKeyed.set(k, list);
    }

    for (const r of accessRows) {
      const permissions = permsKeyed.get(`${r.userId}:${r.outletId}`) ?? [];
      const arr = map.get(r.userId) ?? [];
      arr.push({
        outletId: r.outletId,
        outletCode: r.outletCode,
        tradeName: r.tradeName,
        title: r.title,
        maxDiscountBps: r.maxDiscountBps,
        maxVoidMinor: Number(r.maxVoidMinor),
        isActive: r.isActive,
        permissions,
        hasWebAccess: permissions.includes('web.access'),
        hasPosAccess: permissions.includes('pos.access'),
      });
      map.set(r.userId, arr);
    }
    return map;
  });

  const members: MemberView[] = userRows
    .filter((u) => ctx.isOwner || u.isOwner || (accessByUser.get(u.id)?.length ?? 0) > 0)
    .map((u) => ({
      userId: u.id,
      username: u.username,
      fullName: u.fullName,
      email: u.email,
      hasRealEmail: u.hasRealEmail,
      phone: u.phone,
      isOwner: u.isOwner,
      canAccessMultipleOutlets: u.isOwner || u.canAccessMultipleOutlets,
      primaryOutletId: u.primaryOutletId,
      hasPosPin: Boolean(u.posPinHash),
      isActive: u.isActive,
      outletAccess: accessByUser.get(u.id) ?? [],
    }));

  return { manageableOutlets, members };
}

export async function requireStaffPageContext() {
  const base = await requireWebAccess();
  return requireOutletPermission(base.activeOutlet.outletId, 'web.staff.manage');
}
