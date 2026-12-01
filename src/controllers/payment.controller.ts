import { Request, Response, NextFunction } from 'express';
import * as paymentService from '../services/payment.service';
import { generateReceiptPdfBuffer } from '../services/receiptPdf.service';
import { AppError } from '../utils/AppError';

const assertPaymentCityAccess = (user: any, cityId?: string | null) => {
  if (user?.role === 'City Manager' && (!user.cityId || cityId !== user.cityId)) {
    throw new AppError('Forbidden: Payment is outside your city', 403);
  }
};

export const recordPayment = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = (req as any).user;
    const allowedCityId = user?.role === 'City Manager' ? (user.cityId || '__NO_CITY__') : undefined;
    const payment = await paymentService.recordPayment(
      req.body,
      user.id,
      user.role,
      req.ip,
      allowedCityId
    );
    res.status(201).json({ success: true, data: payment });
  } catch (error) {
    next(error);
  }
};

export const getPayments = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const user = (req as any).user;
    const { invoice_id, customer_id } = req.query;
    const filters: any = {};
    if (invoice_id) filters.invoice_id = invoice_id as string;
    if (customer_id) filters.customer_id = customer_id as string;
    if (user?.role === 'City Manager') {
      filters.city_id = user.cityId || '__NO_CITY__';
    }
    
    const payments = await paymentService.getPayments(filters);
    res.json({ success: true, data: payments });
  } catch (error) {
    next(error);
  }
};

export const getPaymentById = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const payment = await paymentService.getPaymentById(req.params.id as string);
    assertPaymentCityAccess((req as any).user, (payment as any).invoice?.city_id);
    res.json({ success: true, data: payment });
  } catch (error) {
    next(error);
  }
};

export const downloadReceipt = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const payment = await paymentService.getPaymentById(req.params.id as string);

    // We need the invoice for customer details
    const invoice = (payment as any).invoice;
    if (!invoice) {
      throw new AppError('Associated invoice not found', 404);
    }
    assertPaymentCityAccess((req as any).user, invoice.city_id);

    const pdfBuffer = await generateReceiptPdfBuffer({ payment, invoice });

    // Set response headers
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename=Receipt-${payment.payment_number}.pdf`);
    res.send(pdfBuffer);
  } catch (error) {
    next(error);
  }
};
