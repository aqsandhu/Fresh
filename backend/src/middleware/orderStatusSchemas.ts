// Request rules of the office status list, goods that are still with a rider,
// and entries a rider's phone could not record.
import Joi from 'joi';
import { STATUS_REASONS } from '../utils/orderStatusReasons';

/** Why / who of an office status change (one order or many). */
export const statusChangeFields = {
  rider_id: Joi.string().uuid().optional().allow(null),
  reason_code: Joi.string().valid(...Object.keys(STATUS_REASONS)).allow(null),
  reason: Joi.string().max(500).allow('', null),
};

export const goodsDueSchema = Joi.object({
  outcome: Joi.string().valid('returned', 'missing').required(),
  note: Joi.string().trim().max(300).allow('', null),
});

export const riderSyncIssueSchema = Joi.object({
  entry_id: Joi.string().min(1).max(100).required(),
  action: Joi.string().valid('pickup', 'deliver', 'fail', 'proof').required(),
  task_id: Joi.string().max(64).allow('', null),
  reference: Joi.string().max(60).allow('', null),
  reason: Joi.string().trim().min(1).max(500).required(),
  saved_at: Joi.date().iso().allow(null),
  cash_amount: Joi.number().min(0).max(10_000_000).allow(null),
});
