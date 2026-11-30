import { Request, Response } from 'express';
import * as jobService from '../services/job.service';
import * as dispatchService from '../services/dispatch.service';
import { sendSuccess } from '../utils/response.util';
import { AppError } from '../utils/AppError';

export const getJobs = async (req: Request, res: Response) => {
  const user = (req as any).user;
  
  const filters: any = { ...req.query };
  
  // Enforce RBAC filtering
  if (user.role === 'Field Staff' || user.role === 'Technician') {
    filters.assigned_user_id = user.id;
  } else if (user.role === 'City Manager') {
    filters.city_id = user.cityId || '__NO_CITY__';
  }

  const jobs = await jobService.getJobs(filters);
  sendSuccess(res, 200, 'Jobs retrieved', jobs);
};

export const getJobById = async (req: Request, res: Response) => {
  const user = (req as any).user;
  const job = await jobService.getJobById(req.params.id as string);

  if ((user.role === 'Field Staff' || user.role === 'Technician') && job.assigned_user_id !== user.id) {
    throw new AppError('Forbidden: Job is not assigned to you', 403);
  }
  if (user.role === 'City Manager' && (!user.cityId || job.booking?.city_id !== user.cityId)) {
    throw new AppError('Forbidden: Job is outside your city', 403);
  }

  sendSuccess(res, 200, 'Job retrieved', job);
};

export const createJobFromBooking = async (req: Request, res: Response) => {
  const user = (req as any).user;
  const { bookingId } = req.params;
  const { priority } = req.body;
  const job = await jobService.createJobFromBooking(bookingId as string, user.id, priority);
  sendSuccess(res, 201, 'Job created', job);
};

export const updateJobStatus = async (req: Request, res: Response) => {
  const user = (req as any).user;
  const { status, failureReason, cancellationReason, completionNotes, version_token } = req.body;
  const ipAddress = req.ip || req.connection.remoteAddress;

  const job = await jobService.transitionJobStatus(
    req.params.id as string, 
    status, 
    user.id, 
    user.role, 
    ipAddress as string, 
    { failureReason, cancellationReason, completionNotes, versionToken: version_token }
  );
  
  sendSuccess(res, 200, 'Job status updated', job);
};

export const assignJob = async (req: Request, res: Response) => {
  const user = (req as any).user;
  const { assigned_user_id, version_token, override_conflict } = req.body;

  if (user.role === 'City Manager') {
    const existingJob = await jobService.getJobById(req.params.id as string);
    if (!user.cityId || existingJob.booking?.city_id !== user.cityId) {
      throw new AppError('Forbidden: Cannot assign job outside your city', 403);
    }
  }
  
  await dispatchService.assignTechnician(req.params.id as string, assigned_user_id, user.id, version_token, override_conflict);
  sendSuccess(res, 200, 'Job assigned successfully', {});
};

export const rescheduleJob = async (req: Request, res: Response) => {
  const user = (req as any).user;
  const { new_scheduled_start, version_token } = req.body;

  if (user.role === 'City Manager') {
    const existingJob = await jobService.getJobById(req.params.id as string);
    if (!user.cityId || existingJob.booking?.city_id !== user.cityId) {
      throw new AppError('Forbidden: Cannot reschedule job outside your city', 403);
    }
  }
  
  await dispatchService.rescheduleJob(req.params.id as string, new_scheduled_start, user.id, version_token);
  sendSuccess(res, 200, 'Job rescheduled successfully', {});
};

export const getCalendarJobs = async (req: Request, res: Response) => {
  const user = (req as any).user;
  const { start_date, end_date, city_id, status, assigned_user_id } = req.query;

  if (!start_date || !end_date) {
    return sendSuccess(res, 400, 'start_date and end_date are required', null);
  }

  const filters: any = {};
  if (status) filters.status = status;
  if (assigned_user_id) filters.assigned_user_id = assigned_user_id;

  // RBAC for City Manager (JWT encodes cityId in camelCase)
  if (user.role === 'City Manager') {
    filters.city_id = user.cityId || '__NO_CITY__';
  } else if (city_id) {
    filters.city_id = city_id as string;
  }

  const jobs = await jobService.getJobsByDateRange(start_date as string, end_date as string, filters);

  // Compute KPIs
  // Compute KPIs for the selected date
  const targetDate = new Date(start_date as string);
  const nextDate = new Date(end_date as string);

  const kpis = {
    total_today: 0,   // Active jobs (excludes Cancelled)
    unassigned: 0,
    assigned: 0,
    running: 0,
    delayed: 0,
    completed: 0,
    cancelled: 0
  };

  const now = new Date();
  const TERMINAL_STATUSES = ['Cancelled', 'Completed', 'Failed', 'NoAccess', 'CustomerNotAvailable'];
  // Delayed: only Pending or Assigned jobs that are 30+ minutes past their scheduled start
  const DELAYED_ELIGIBLE = ['Pending', 'Assigned'];

  jobs.forEach(job => {
    const jobDate = new Date(job.scheduled_start);
    const isTargetDay = jobDate >= targetDate && jobDate <= nextDate;
    
    if (isTargetDay) {
      if (job.status === 'Cancelled') {
        kpis.cancelled++;
        return; // Cancelled jobs do not count toward any active metric
      }

      if (job.status === 'Completed') {
        kpis.completed++;
        return; // Completed jobs do not count toward active totals
      }

      // Active job
      kpis.total_today++;
      
      if (!job.assigned_user_id) kpis.unassigned++;
      if (job.assigned_user_id && !['Travelling', 'Arrived', 'Started'].includes(job.status)) kpis.assigned++;
      if (['Travelling', 'Arrived', 'Started'].includes(job.status)) kpis.running++;

      // Delayed: only Pending or Assigned, and 30+ mins past scheduled start
      if (DELAYED_ELIGIBLE.includes(job.status)) {
        const threshold = new Date(jobDate.getTime() + 30 * 60000);
        if (now > threshold) kpis.delayed++;
      }
    }
  });

  sendSuccess(res, 200, 'Calendar jobs retrieved', { jobs, kpis });
};

export const uploadJobPhotos = async (req: Request, res: Response) => {
  const user = (req as any).user;
  const { id } = req.params;
  const { category } = req.body; // 'Before' | 'After' | 'Other'
  const files = req.files as Express.Multer.File[];

  if (!files || files.length === 0) {
    return sendSuccess(res, 400, 'No photos uploaded', null);
  }

  const validCategories = ['Before', 'After', 'Inspection', 'Other'];
  const mediaCategory = validCategories.includes(category) ? category : 'Other';

  // Route every file through MediaService — controller has no knowledge of storage
  const { uploadJobMedia } = await import('../services/media.service');

  const saved = await Promise.all(
    files.map(file => uploadJobMedia(id as string, user.id, file, mediaCategory))
  );

  sendSuccess(res, 201, `${saved.length} photo(s) uploaded successfully`, saved);
};

