import { PrismaClient, ComplaintStatus, LeadStatus, InvoiceStatus, PaymentStatus, ExpenseStatus } from '@prisma/client';

const prisma = new PrismaClient();

export const getAlertsSummary = async (user: any) => {
  const role = user?.role || '';
  const cityId = user?.cityId;
  const userId = user?.id;

  const isField = role === 'Field Staff' || role === 'Technician';
  const isCityMgr = role === 'City Manager';
  const isFinance = role === 'Finance';
  const isSupport = role === 'Support Agent';
  const isApprover = ['Super Admin', 'Finance'].includes(role);
  const canSeeExpenses = ['Super Admin', 'City Manager', 'Finance'].includes(role);
  const canSeeLeads = ['Super Admin', 'City Manager', 'Support Agent'].includes(role);
  const canSeeInvoices = ['Super Admin', 'City Manager', 'Finance'].includes(role);

  const cityScope = isCityMgr ? (cityId || '__NO_CITY__') : undefined;

  const [openComplaints, newLeads, dueFollowUps, unpaidInvoices, pendingExpenses, rejectedExpenses] = await Promise.all([
    isFinance
      ? Promise.resolve(0)
      : prisma.complaint.count({
          where: {
            status: ComplaintStatus.Open,
            ...(isField || isSupport ? { assigned_to: userId } : {}),
            ...(cityScope ? { customer: { bookings: { some: { city_id: cityScope } } } } : {}),
          },
        }),
    canSeeLeads
      ? prisma.lead.count({
          where: {
            status: LeadStatus.New,
            ...(cityScope ? { city_id: cityScope } : {}),
          },
        })
      : Promise.resolve(0),
    canSeeLeads
      ? prisma.lead.count({
          where: {
            status: LeadStatus.FollowUp,
            follow_up_date: { lte: new Date() },
            ...(cityScope ? { city_id: cityScope } : {}),
          },
        })
      : Promise.resolve(0),
    canSeeInvoices
      ? prisma.invoice.count({
          where: {
            status: InvoiceStatus.Issued,
            payment_status: PaymentStatus.Unpaid,
            ...(cityScope ? { city_id: cityScope } : {}),
          },
        })
      : Promise.resolve(0),
    isApprover ? prisma.expense.count({ where: { status: ExpenseStatus.Submitted } }) : Promise.resolve(0),
    canSeeExpenses && userId
      ? prisma.expense.count({ where: { status: ExpenseStatus.Rejected, created_by: userId } })
      : Promise.resolve(0),
  ]);

  return {
    openComplaints,
    newLeads,
    dueFollowUps,
    unpaidInvoices,
    pendingExpenses,
    rejectedExpenses,
    total: openComplaints + newLeads + dueFollowUps + unpaidInvoices + pendingExpenses + rejectedExpenses,
  };
};
