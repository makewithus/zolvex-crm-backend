import prisma from '../lib/prisma';

export const getAllLostReasons = async () => {
  return prisma.lostReason.findMany();
};

export const createLostReason = async (data: any) => {
  return prisma.lostReason.create({ data });
};
