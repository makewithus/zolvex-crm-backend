import { Request, Response } from 'express';
import * as bookingService from '../services/booking.service';
import { AppError } from '../utils/AppError';

export const getBookings = async (req: Request, res: Response) => {
  const user = (req as any).user;
  const query: any = { ...req.query };

  if (user.role === 'City Manager') {
    query.city_id = user.cityId || '__NO_CITY__';
  } else if (user.role === 'Field Staff' || user.role === 'Technician') {
    query.assigned_user_id = user.id;
  }

  const result = await bookingService.getBookings(query);
  res.status(200).json({ status: 'success', data: result });
};

export const getBookingById = async (req: Request, res: Response) => {
  const user = (req as any).user;
  const booking = await bookingService.getBookingById(req.params.id as string);

  if (user.role === 'City Manager' && (!user.cityId || booking.city_id !== user.cityId)) {
    throw new AppError('Forbidden: Booking is outside your city', 403);
  }
  if (
    (user.role === 'Field Staff' || user.role === 'Technician') &&
    booking.assigned_user_id !== user.id &&
    (booking as any).job?.assigned_user_id !== user.id
  ) {
    throw new AppError('Forbidden: Booking is not assigned to you', 403);
  }

  res.status(200).json({ status: 'success', data: booking });
};

const assertCityManagerBookingAccess = async (user: any, bookingId: string, requestedCityId?: string) => {
  if (user?.role !== 'City Manager') return;
  if (!user.cityId) {
    throw new AppError('Forbidden: Booking is outside your city', 403);
  }
  const existing = await bookingService.getBookingById(bookingId);
  if (existing.city_id !== user.cityId) {
    throw new AppError('Forbidden: Booking is outside your city', 403);
  }
  if (requestedCityId && requestedCityId !== user.cityId) {
    throw new AppError('Forbidden: Cannot move booking outside your city', 403);
  }
};

export const createBooking = async (req: any, res: Response) => {
  if (req.user?.role === 'City Manager' && (!req.user.cityId || (req.body.city_id && req.body.city_id !== req.user.cityId))) {
    throw new AppError('Forbidden: Cannot create booking outside your city', 403);
  }
  const booking = await bookingService.createBooking(req.body, req.user!.id);
  res.status(201).json({ status: 'success', data: booking });
};

export const convertLeadToBooking = async (req: any, res: Response) => {
  let allowedCityId: string | undefined;
  if (req.user?.role === 'City Manager') {
    if (!req.user.cityId) {
      throw new AppError('Forbidden: Cannot convert booking outside your city', 403);
    }
    allowedCityId = req.user.cityId;
  }
  const booking = await bookingService.convertLeadToBooking(req.params.leadId, req.body, req.user!.id, allowedCityId);
  res.status(201).json({ status: 'success', data: booking });
};

export const updateBooking = async (req: any, res: Response) => {
  await assertCityManagerBookingAccess(req.user, req.params.id, req.body?.city_id);
  const booking = await bookingService.updateBooking(req.params.id, req.body, req.user!.id);
  res.status(200).json({ status: 'success', data: booking });
};

export const updateBookingStatus = async (req: any, res: Response) => {
  await assertCityManagerBookingAccess(req.user, req.params.id);
  const booking = await bookingService.updateBookingStatus(req.params.id, req.body.status, req.user!.id);
  res.status(200).json({ status: 'success', data: booking });
};

export const rescheduleBooking = async (req: any, res: Response) => {
  await assertCityManagerBookingAccess(req.user, req.params.id);
  const booking = await bookingService.rescheduleBooking(req.params.id, req.body, req.user!.id);
  res.status(200).json({ status: 'success', data: booking });
};

export const cancelBooking = async (req: any, res: Response) => {
  await assertCityManagerBookingAccess(req.user, req.params.id);
  const booking = await bookingService.cancelBooking(req.params.id, req.body.cancel_reason, req.user!.id);
  res.status(200).json({ status: 'success', data: booking });
};
