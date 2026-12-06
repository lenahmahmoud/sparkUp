import mongoose from 'mongoose';

export const ANALYSIS_JOB_STATUSES = Object.freeze([
  'queued',
  'processing',
  'completed',
  'failed',
  'cancelled',
]);

export const ANALYSIS_JOB_PROVIDERS = Object.freeze(['mock', 'http']);

export const ANALYSIS_STAGE_STATUSES = Object.freeze([
  'pending',
  'active',
  'done',
]);

const stageSchema = new mongoose.Schema(
  {
    key: { type: String, required: true },
    label: { type: String, required: true },
    status: {
      type: String,
      enum: ANALYSIS_STAGE_STATUSES,
      default: 'pending',
    },
  },
  { _id: false }
);

const errorSchema = new mongoose.Schema(
  {
    code: { type: String, required: true },
    message: { type: String, required: true },
  },
  { _id: false }
);

const analysisJobSchema = new mongoose.Schema(
  {
    startupId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Startup',
      required: true,
    },
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    active: { type: Boolean, default: false },
    status: {
      type: String,
      enum: ANALYSIS_JOB_STATUSES,
      default: 'queued',
    },
    provider: {
      type: String,
      enum: ANALYSIS_JOB_PROVIDERS,
      default: 'mock',
    },
    providerJobId: { type: String, default: null },
    deckFileId: { type: String, default: null },
    deckPageCount: { type: Number, default: null },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    progress: { type: Number, default: 0, min: 0, max: 100 },
    stages: { type: [stageSchema], default: [] },
    // Already sanitized. Raw AI output is never stored.
    result: { type: mongoose.Schema.Types.Mixed, default: null },
    error: { type: errorSchema, default: null },
    appliedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

analysisJobSchema.index({ startupId: 1, createdAt: -1 });
analysisJobSchema.index(
  { startupId: 1 },
  {
    // Explicit name avoids colliding with the legacy auto-named startupId_1
    // index that exists in older databases from the Phase 0 placeholder model.
    name: 'uniq_active_startup',
    unique: true,
    partialFilterExpression: { active: true },
  }
);

export default mongoose.model('AnalysisJob', analysisJobSchema);
