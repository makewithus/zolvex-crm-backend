import { Request, Response } from 'express';
import * as leadService from '../services/lead.service';
import { sendSuccess } from '../utils/response.util';
import { AppError } from '../utils/AppError';

const assertCityManagerLeadAccess = async (user: any, leadId: string, requestedCityId?: string) => {
  if (user?.role !== 'City Manager') return;
  if (!user.cityId) {
    throw new AppError('Forbidden: City Manager has no assigned city', 403);
  }
  const existing = await leadService.getLeadById(leadId);
  if (existing.city_id && existing.city_id !== user.cityId) {
    throw new AppError('Forbidden: Lead is outside your city', 403);
  }
  if (requestedCityId && requestedCityId !== user.cityId) {
    throw new AppError('Forbidden: Cannot assign lead outside your city', 403);
  }
};

export const getLeads = async (req: Request, res: Response) => {
  const user = (req as any).user;
  const cityId = user.role === 'City Manager' ? (user.cityId || '__NO_CITY__') : undefined;
  const limit = req.query.limit ? parseInt(req.query.limit as string, 10) : undefined;
  const leads = await leadService.getAllLeads(cityId, limit);
  sendSuccess(res, 200, 'Leads retrieved', leads);
};

export const getLeadById = async (req: Request, res: Response) => {
  const user = (req as any).user;
  const cityId = user.role === 'City Manager' ? (user.cityId || '__NO_CITY__') : undefined;
  const lead = await leadService.getLeadById(req.params.id as string, cityId);
  sendSuccess(res, 200, 'Lead retrieved', lead);
};

export const createLead = async (req: Request, res: Response) => {
  const user = (req as any).user;
  if (user.role === 'City Manager') {
    if (!user.cityId) {
      throw new AppError('Forbidden: City Manager has no assigned city', 403);
    }
    if (req.body.city_id && req.body.city_id !== user.cityId) {
      throw new AppError('Forbidden: Cannot create lead outside your city', 403);
    }
  }
  const lead = await leadService.createLead(req.body, user.id);
  sendSuccess(res, 201, 'Lead created', lead);
};

export const updateLead = async (req: Request, res: Response) => {
  const user = (req as any).user;
  await assertCityManagerLeadAccess(user, req.params.id as string, req.body?.city_id);
  const lead = await leadService.updateLead(req.params.id as string, req.body, user.id);
  sendSuccess(res, 200, 'Lead updated', lead);
};

export const addLeadNote = async (req: Request, res: Response) => {
  const user = (req as any).user;
  const { id } = req.params;
  await assertCityManagerLeadAccess(user, id as string);
  const { note_text } = req.body;
  const note = await leadService.createLeadNote(id as string, note_text, user.id);
  sendSuccess(res, 201, 'Lead note added', note);
};
