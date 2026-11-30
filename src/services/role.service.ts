import prisma from '../lib/prisma';

export const getAllRoles = async () => {
  return prisma.role.findMany({
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    include: {
      _count: {
        select: { users: true }
      }
    }
  });
};
