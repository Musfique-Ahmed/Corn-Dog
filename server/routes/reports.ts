import { Router } from 'express';
import { asyncRouter, wrap } from '../utils/asyncHandler';
import {
  classPdfStream,
  studentPdfStream,
  rosterCsvStream,
  atRiskCsvStream,
} from '../reports/service';

const router = asyncRouter();

/** GET /api/reports/cohorts/:id/pdf */
router.get(
  '/cohorts/:id/pdf',
  wrap(async (req, res) => {
    await classPdfStream(req, res);
  })
);

/** GET /api/reports/students/:id/pdf */
router.get(
  '/students/:id/pdf',
  wrap(async (req, res) => {
    await studentPdfStream(req, res);
  })
);

/** GET /api/reports/cohorts/:id/roster.csv */
router.get(
  '/cohorts/:id/roster.csv',
  wrap(async (req, res) => {
    await rosterCsvStream(req, res);
  })
);

/** GET /api/reports/cohorts/:id/at-risk.csv */
router.get(
  '/cohorts/:id/at-risk.csv',
  wrap(async (req, res) => {
    await atRiskCsvStream(req, res);
  })
);

export default router;
