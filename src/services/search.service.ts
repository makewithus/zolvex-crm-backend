import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

export const globalSearch = async (query: string, user?: { id?: string; role?: string; cityId?: string }) => {
  const q = query.trim();
  if (q.length < 2) {
    return { customers: [], leads: [], bookings: [], invoices: [] };
  }

  const role = user?.role || '';
  const cityId = role === 'City Manager' ? (user?.cityId || '__NO_CITY__') : undefined;
  const isField = role === 'Field Staff' || role === 'Technician';
  const canSeeLeads = ['Super Admin', 'City Manager', 'Support Agent'].includes(role) || !role;
  const canSeeInvoices = ['Super Admin', 'City Manager', 'Finance'].includes(role) || !role;

  const customerWhere: any = {
    OR: [
      { name: { contains: q, mode: 'insensitive' } },
      { phone: { contains: q, mode: 'insensitive' } },
    ],
  };
  if (cityId) {
    customerWhere.AND = [{
      OR: [
        { bookings: { some: { city_id: cityId } } },
        { leads: { some: { city_id: cityId } } },
      ],
    }];
  } else if (isField && user?.id) {
    customerWhere.AND = [{
      bookings: { some: { OR: [{ assigned_user_id: user.id }, { job: { assigned_user_id: user.id } }] } },
    }];
  }

  const bookingWhere: any = { booking_id: { startsWith: q, mode: 'insensitive' } };
  if (cityId) bookingWhere.city_id = cityId;
  if (isField && user?.id) {
    bookingWhere.OR = [{ assigned_user_id: user.id }, { job: { assigned_user_id: user.id } }];
  }

  const [customers, leads, bookings, invoices] = await Promise.all([
    prisma.customer.findMany({
      where: customerWhere,
      take: 5,
      select: { id: true, name: true, phone: true },
    }),
    canSeeLeads
      ? prisma.lead.findMany({
          where: {
            OR: [
              { name: { contains: q, mode: 'insensitive' } },
              { phone: { contains: q, mode: 'insensitive' } },
            ],
            ...(cityId ? { city_id: cityId } : {}),
          },
          take: 5,
          select: { id: true, name: true, phone: true, status: true },
        })
      : Promise.resolve([]),
    prisma.booking.findMany({
      where: bookingWhere,
      take: 5,
      select: { id: true, booking_id: true, customer_name: true, status: true },
    }),
    canSeeInvoices
      ? prisma.invoice.findMany({
          where: {
            invoice_number: { startsWith: q, mode: 'insensitive' },
            ...(cityId ? { city_id: cityId } : {}),
          },
          take: 5,
          select: { id: true, invoice_number: true, customer_name: true, status: true },
        })
      : Promise.resolve([]),
  ]);

  return { customers, leads, bookings, invoices };
};
