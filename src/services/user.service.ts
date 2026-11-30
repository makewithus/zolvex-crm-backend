import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcrypt';
import { AppError } from '../utils/AppError';

const prisma = new PrismaClient();

const CITY_MANAGER_MANAGED_ROLES = ['Field Staff', 'Support Agent', 'Technician'];

export interface UserActorContext {
  id: string;
  role: string;
  cityId?: string;
}

export const getAllUsers = async (roleName: string, cityId?: string) => {
  const where = roleName === 'City Manager' ? { city_id: cityId || '__NO_CITY__' } : {};
  return prisma.user.findMany({
    where,
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    select: { id: true, name: true, phone: true, is_active: true, joining_date: true, skill_tags: true, role: true, city: true }
  });
};

export const getAssignableUsers = async (roleName: string, cityId?: string) => {
  const where: any = { is_active: true };
  if (roleName === 'City Manager') {
    where.city_id = cityId || '__NO_CITY__';
  }
  return prisma.user.findMany({
    where,
    orderBy: [{ name: 'asc' }],
    select: {
      id: true,
      name: true,
      is_active: true,
      city_id: true,
      role: { select: { name: true } },
    },
  });
};

export const getUserById = async (id: string) => {
  const user = await prisma.user.findUnique({
    where: { id },
    select: { id: true, name: true, phone: true, is_active: true, joining_date: true, skill_tags: true, city_id: true, role: { select: { name: true } }, city: true }
  });
  if (!user) throw new AppError('User not found', 404);
  if (!user.is_active) throw new AppError('Account has been deactivated', 401);
  return user;
};

export const createUser = async (userData: any, passwordRaw: string, actor?: UserActorContext) => {
  if (actor && actor.role === 'City Manager') {
    if (!actor.cityId) {
      throw new AppError('Forbidden: City Manager has no city assigned', 403);
    }
    const targetRole = await prisma.role.findUnique({ where: { id: userData.role_id } });
    if (!targetRole || !CITY_MANAGER_MANAGED_ROLES.includes(targetRole.name)) {
      throw new AppError('Forbidden: City Managers can only create Field Staff or Support Agent accounts', 403);
    }
    if (userData.city_id && userData.city_id !== actor.cityId) {
      throw new AppError('Forbidden: City Managers can only create users within their assigned city', 403);
    }
  }

  const password_hash = await bcrypt.hash(passwordRaw, 10);
  // Sanitise optional FK: empty string "" must become null, not a FK lookup
  const sanitised = {
    ...userData,
    city_id: actor?.role === 'City Manager' ? actor.cityId : (userData.city_id || null),
  };
  return prisma.user.create({
    data: { ...sanitised, password_hash }
  });
};

export const updateUser = async (id: string, data: any, actor?: UserActorContext) => {
  const user = await prisma.user.findUnique({
    where: { id },
    include: { role: true }
  });
  if (!user) throw new AppError('User not found', 404);

  if (actor && actor.role === 'City Manager') {
    if (!actor.cityId || user.city_id !== actor.cityId) {
      throw new AppError('Forbidden: Cannot modify a user outside your city', 403);
    }
    if (!CITY_MANAGER_MANAGED_ROLES.includes(user.role.name)) {
      throw new AppError('Forbidden: City Managers cannot modify Super Admin, Finance, or City Manager accounts', 403);
    }
    if (data.role_id && data.role_id !== user.role_id) {
      const targetRole = await prisma.role.findUnique({ where: { id: data.role_id } });
      if (!targetRole || !CITY_MANAGER_MANAGED_ROLES.includes(targetRole.name)) {
        throw new AppError('Forbidden: City Managers cannot promote users to privileged roles', 403);
      }
    }
    if ('city_id' in data && data.city_id !== actor.cityId) {
      throw new AppError('Forbidden: City Managers cannot reassign users to another city', 403);
    }
  }
  
  // Sanitise optional FK: empty string "" must become null, not a FK lookup
  const sanitised = { ...data };
  if ('city_id' in sanitised) {
    sanitised.city_id = sanitised.city_id || null;
  }
  
  return prisma.user.update({
    where: { id },
    data: sanitised,
    select: { id: true, name: true, phone: true, is_active: true, joining_date: true, skill_tags: true, role: true, city: true }
  });
};

export const resetPassword = async (id: string, newPasswordRaw: string, actor?: UserActorContext) => {
  const user = await prisma.user.findUnique({
    where: { id },
    include: { role: true }
  });
  if (!user) throw new AppError('User not found', 404);

  if (actor && actor.role === 'City Manager') {
    if (!actor.cityId || user.city_id !== actor.cityId) {
      throw new AppError('Forbidden: Cannot reset password for a user outside your city', 403);
    }
    if (!CITY_MANAGER_MANAGED_ROLES.includes(user.role.name)) {
      throw new AppError('Forbidden: City Managers cannot reset passwords for privileged accounts', 403);
    }
  }

  const password_hash = await bcrypt.hash(newPasswordRaw, 10);
  await prisma.user.update({
    where: { id },
    data: { password_hash }
  });
  return true;
};
