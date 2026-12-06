import mongoose from 'mongoose';

export const ANALYSIS_JOB_STATUSES = Object.freeze([
  'processing',
  'completed',
  'failed',
  'cancelled',
]);

const analysisJobSchema = new mongoose.Schema(
  {
    startupId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Startup',
      required: true,
      index: true,
    },
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ANALYSIS_JOB_STATUSES,
      default: 'processing',
      index: true,
    },
    stage: { type: Number, default: 0, min: 0 },
    progress: { type: Number, default: 0, min: 0, max: 100 },
    scenario: { type: String, default: 'normal' },
    result: { type: mongoose.Schema.Types.Mixed, default: null },
    errorCode: { type: String, default: null },
    errorMessage: { type: String, default: null },
    startedAt: { type: Date, default: null },
    completedAt: { type: Date, default: null },
  },
  { timestamps: true }
);

export default mongoose.model('AnalysisJob', analysisJobSchema);
