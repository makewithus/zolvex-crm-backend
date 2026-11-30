import { Router } from 'express';
import { getUsers, getAssignableUsers, createUser, updateUser, resetPassword } from '../../controllers/user.controller';
import { protect } from '../../middlewares/auth.middleware';
import { validateRequest } from '../../middlewares/validate.middleware';
import { createUserSchema, updateUserSchema, resetPasswordSchema } from '../../validations/user.validation';
import { authorize } from '../../middlewares/rbac.middleware';
import { catchAsync } from '../../utils/catchAsync';

const router = Router();
router.use(protect);

// Minimal active-agent directory for lead & WhatsApp thread assignment (Support Agent+)
router.get('/assignable', authorize('Super Admin', 'City Manager', 'Support Agent'), catchAsync(getAssignableUsers));

router.use(authorize('Super Admin', 'City Manager'));
router.get('/', catchAsync(getUsers));
router.post('/', validateRequest(createUserSchema), catchAsync(createUser));
router.patch('/:id', validateRequest(updateUserSchema), catchAsync(updateUser));
router.patch('/:id/reset-password', validateRequest(resetPasswordSchema), catchAsync(resetPassword));
export default router;

