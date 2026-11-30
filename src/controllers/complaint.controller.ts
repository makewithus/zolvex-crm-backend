import { Request, Response } from 'express';
import { ComplaintService } from '../services/complaint.service';
import { PrismaClient } from '@prisma/client';
import { createComplaintSchema, assignComplaintSchema, resolveComplaintSchema, escalateComplaintSchema, closeComplaintSchema } from '../validations/complaint.validation';
import { logger } from '../utils/logger';

const prisma = new PrismaClient();

export class ComplaintController {
  
  static async createComplaint(req: any, res: Response) {
    try {
      const { error, value } = createComplaintSchema.validate(req.body);
      if (error) return res.status(400).json({ error: error.details[0].message });

      // User creating the complaint is extracted from auth context
      const created_by = req.user!.id;

      const complaint = await ComplaintService.createComplaint({
        ...value,
        created_by
      });

      return res.status(201).json(complaint);
    } catch (error: any) {
      logger.error('Error creating complaint:', error);
      return res.status(500).json({ error: 'Failed to create complaint' });
    }
  }

  static async getComplaints(req: any, res: Response) {
    try {
      // Basic filtering support
      const { status, city_id, service_id, date_from, date_to } = req.query;
      const user = req.user!;
      
      let whereClause: any = {};
      
      if (status) whereClause.status = status;
      
      if (date_from || date_to) {
        whereClause.created_at = {};
        if (date_from) {
          const from = new Date(date_from as string);
          from.setHours(0, 0, 0, 0);
          whereClause.created_at.gte = from;
        }
        if (date_to) {
          const to = new Date(date_to as string);
          to.setHours(23, 59, 59, 999);
          whereClause.created_at.lte = to;
        }
      }

      let customerCondition: any = {};
      let hasCustomerCondition = false;
      let bookingCondition: any = {};
      let hasBookingCondition = false;

      // RBAC filtering
      if (user.role === 'City Manager') {
        bookingCondition.city_id = user.cityId || '__NO_CITY__';
        hasBookingCondition = true;
      } else if (['Field Staff', 'Technician', 'Support Agent'].includes(user.role)) {
        whereClause.assigned_to = user.id;
      }

      if (city_id && user.role === 'Super Admin') {
        bookingCondition.city_id = city_id as string;
        hasBookingCondition = true;
      }

      if (service_id) {
        bookingCondition.service_id = service_id as string;
        hasBookingCondition = true;
      }

      if (hasBookingCondition) {
        customerCondition.bookings = { some: bookingCondition };
        hasCustomerCondition = true;
      }

      if (hasCustomerCondition) {
        whereClause.customer = customerCondition;
      }

      const complaints = await prisma.complaint.findMany({
        where: whereClause,
        include: {
          customer: { select: { id: true, name: true, phone: true } },
          assignedTo: { select: { id: true, name: true } },
        },
        orderBy: { created_at: 'desc' }
      });

      return res.json(complaints);
    } catch (error: any) {
      logger.error('Error fetching complaints:', error);
      return res.status(500).json({ error: 'Failed to fetch complaints' });
    }
  }

  static async getComplaintById(req: any, res: Response) {
    try {
      const { id } = req.params;
      const complaint = await ComplaintService.getComplaintDetails(id);
      
      // RBAC check
      const user = req.user!;
      if (user.role === 'City Manager') {
         if (!user.cityId) {
           return res.status(403).json({ error: 'Forbidden: Out of city' });
         }
         // Fetch if this customer has any bookings in the CM's city
         const hasBookingInCity = await prisma.booking.findFirst({
           where: { customer_id: complaint.customer_id, city_id: user.cityId }
         });
         const hasLeadInCity = await prisma.lead.findFirst({
           where: { customer_id: complaint.customer_id, city_id: user.cityId }
         });
         
         if (!hasBookingInCity && !hasLeadInCity) {
             return res.status(403).json({ error: 'Forbidden: Out of city' });
         }
      } else if (['Field Staff', 'Technician', 'Support Agent'].includes(user.role)) {
         if (complaint.assigned_to !== user.id) {
             return res.status(403).json({ error: 'Forbidden: Not assigned to you' });
         }
      }

      return res.json(complaint);
    } catch (error: any) {
      if (error.code === 'P2025' || error.name === 'NotFoundError') {
        return res.status(404).json({ error: 'Complaint not found' });
      }
      logger.error('Error fetching complaint:', error);
      return res.status(500).json({ error: 'Failed to fetch complaint' });
    }
  }

  static async assignComplaint(req: any, res: Response) {
    try {
      const { error, value } = assignComplaintSchema.validate(req.body);
      if (error) return res.status(400).json({ error: error.details[0].message });

      const complaint = await ComplaintService.assignComplaint(
        req.params.id,
        value.assigned_to,
        req.user!.id,
        value.note
      );

      return res.json(complaint);
    } catch (error: any) {
      if (error.code === 'P2025') return res.status(404).json({ error: 'Complaint not found' });
      if (error.message?.includes('Invalid complaint status transition')) return res.status(400).json({ error: error.message });
      logger.error('Error assigning complaint:', error);
      return res.status(500).json({ error: 'Failed to assign complaint' });
    }
  }

  static async startComplaint(req: any, res: Response) {
    try {
      const user = req.user!;
      if (['Field Staff', 'Technician', 'Support Agent'].includes(user.role)) {
        const existing = await prisma.complaint.findUniqueOrThrow({ where: { id: req.params.id } });
        if (existing.assigned_to !== user.id) return res.status(403).json({ error: 'Forbidden: Not assigned to you' });
      }

      const complaint = await ComplaintService.startComplaint(req.params.id, user.id);
      return res.json(complaint);
    } catch (error: any) {
      if (error.code === 'P2025') return res.status(404).json({ error: 'Complaint not found' });
      if (error.message?.includes('Invalid complaint status transition')) return res.status(400).json({ error: error.message });
      logger.error('Error starting complaint:', error);
      return res.status(500).json({ error: 'Failed to start complaint' });
    }
  }

  static async resolveComplaint(req: any, res: Response) {
    try {
      const { error, value } = resolveComplaintSchema.validate(req.body);
      if (error) return res.status(400).json({ error: error.details[0].message });

      const user = req.user!;
      if (['Field Staff', 'Technician', 'Support Agent'].includes(user.role)) {
        const existing = await prisma.complaint.findUniqueOrThrow({ where: { id: req.params.id } });
        if (existing.assigned_to !== user.id) return res.status(403).json({ error: 'Forbidden: Not assigned to you' });
      }

      const complaint = await ComplaintService.resolveComplaint(req.params.id, value.resolution_note, user.id);
      return res.json(complaint);
    } catch (error: any) {
      if (error.code === 'P2025') return res.status(404).json({ error: 'Complaint not found' });
      if (error.message?.includes('Invalid complaint status transition')) return res.status(400).json({ error: error.message });
      logger.error('Error resolving complaint:', error);
      return res.status(500).json({ error: 'Failed to resolve complaint' });
    }
  }

  static async escalateComplaint(req: any, res: Response) {
    try {
      const { error, value } = escalateComplaintSchema.validate(req.body);
      if (error) return res.status(400).json({ error: error.details[0].message });

      const complaint = await ComplaintService.escalateComplaint(req.params.id, value.reason, req.user!.id);
      return res.json(complaint);
    } catch (error: any) {
      if (error.code === 'P2025') return res.status(404).json({ error: 'Complaint not found' });
      if (error.message?.includes('Invalid complaint status transition')) return res.status(400).json({ error: error.message });
      logger.error('Error escalating complaint:', error);
      return res.status(500).json({ error: 'Failed to escalate complaint' });
    }
  }

  static async closeComplaint(req: any, res: Response) {
    try {
      const { error, value } = closeComplaintSchema.validate(req.body);
      if (error) return res.status(400).json({ error: error.details[0].message });

      const complaint = await ComplaintService.closeComplaint(req.params.id, req.user!.id, value.note);
      return res.json(complaint);
    } catch (error: any) {
      if (error.code === 'P2025') return res.status(404).json({ error: 'Complaint not found' });
      if (error.message?.includes('Invalid complaint status transition')) return res.status(400).json({ error: error.message });
      logger.error('Error closing complaint:', error);
      return res.status(500).json({ error: 'Failed to close complaint' });
    }
  }

  /**
   * [ADDITIVE] POST /:id/notes — Progress note; does NOT change status
   */
  static async addNote(req: any, res: Response) {
    try {
      const { note } = req.body;
      if (!note || !note.trim()) return res.status(400).json({ error: 'note is required' });

      const user = req.user!;
      if (['Field Staff', 'Technician', 'Support Agent'].includes(user.role)) {
        const existing = await prisma.complaint.findUniqueOrThrow({ where: { id: req.params.id } });
        if (existing.assigned_to !== user.id) return res.status(403).json({ error: 'Forbidden: Not assigned to you' });
      }

      const result = await ComplaintService.addNote(req.params.id, note.trim(), user.id);
      return res.status(201).json(result);
    } catch (error: any) {
      if (error.code === 'P2025') return res.status(404).json({ error: 'Complaint not found' });
      if (error.message?.includes('Cannot add notes to a Closed complaint')) return res.status(400).json({ error: error.message });
      logger.error('Error adding complaint note:', error);
      return res.status(500).json({ error: 'Failed to add note' });
    }
  }
}
