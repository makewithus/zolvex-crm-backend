import prisma from '../lib/prisma';
import { AppError } from '../utils/AppError';

export const getAllCustomers = async () => {
  return prisma.customer.findMany({
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    include: { leads: true }
  });
};

export const getCustomerById = async (id: string) => {
  const customer = await prisma.customer.findUnique({
    where: { id },
    include: {
      leads: { include: { service: true } },
      bookings: {
        orderBy: { created_at: 'desc' },
        include: {
          job: {
            select: {
              id: true,
              job_id: true,
              status: true,
              scheduled_start: true,
              media: {
                orderBy: { uploaded_at: 'asc' },
                select: { id: true, type: true, category: true, url: true, uploaded_by: true, uploaded_at: true },
              },
            },
          },
        },
      },
    },
  });
  if (!customer) throw new AppError('Customer not found', 404);
  return customer;
};

export const updateCustomer = async (id: string, data: any) => {
  const customer = await prisma.customer.findUnique({ where: { id } });
  if (!customer) throw new AppError('Customer not found', 404);

  return prisma.customer.update({
    where: { id },
    data
  });
};
