import { Request, Response } from 'express';
import * as userService from '../services/user.service';
import { sendSuccess } from '../utils/response.util';

export const getUsers = async (req: Request, res: Response) => {
  const user = (req as any).user;
  const users = await userService.getAllUsers(user.role, user.cityId);
  sendSuccess(res, 200, 'Users retrieved', users);
};

export const getAssignableUsers = async (req: Request, res: Response) => {
  const user = (req as any).user;
  const users = await userService.getAssignableUsers(user.role, user.cityId);
  sendSuccess(res, 200, 'Assignable users retrieved', users);
};

export const createUser = async (req: Request, res: Response) => {
  const actor = (req as any).user;
  const { password, ...userData } = req.body;
  const newUser = await userService.createUser(userData, password, actor);
  sendSuccess(res, 201, 'User created', { id: newUser.id });
};

export const updateUser = async (req: Request, res: Response) => {
  const actor = (req as any).user;
  const updatedUser = await userService.updateUser(req.params.id as string, req.body, actor);
  sendSuccess(res, 200, 'User updated', updatedUser);
};

export const resetPassword = async (req: Request, res: Response) => {
  const actor = (req as any).user;
  await userService.resetPassword(req.params.id as string, req.body.new_password, actor);
  sendSuccess(res, 200, 'Password updated successfully');
};
